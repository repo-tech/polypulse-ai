import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromApi = createRequire(path.join(root, "apps", "api-gateway", "package.json"));
const { getEncoding } = requireFromApi("js-tiktoken");
const encoding = getEncoding("cl100k_base");
const repetitions = 3;

const compactSystemPrompt = [
  "Review only semantic bugs not identified by static analysis.",
  "Return structured findings with severity, title, detail, location, and a ready-to-apply replacement snippet.",
  "Keep fixes minimal; never repeat the full input or produce a unified diff.",
].join("\n");

function rustCommand() {
  const configured = process.env.RUST_ANALYZER_PATH;
  if (process.platform === "win32") {
    const candidates = [
      configured,
      path.join(root, "apps", "rust-analyzer", "target", "release", "rust-analyzer.exe"),
    ].filter(Boolean);
    const executable = candidates.find(
      (candidate) => candidate.toLowerCase().endsWith(".exe") && existsSync(candidate),
    );
    if (executable) return { command: executable, args: [] };

    const binary =
      candidates.find((candidate) => existsSync(candidate)) ??
      path.join(root, "apps", "rust-analyzer", "target", "release", "rust-analyzer");
    const match = /^([A-Za-z]):[\\/](.*)$/.exec(binary);
    if (!match) throw new Error(`Cannot convert analyzer path to WSL: ${binary}`);
    const wslPath = `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, "/")}`;
    return { command: "wsl", args: [wslPath] };
  }

  return {
    command:
      configured ??
      path.join(root, "apps", "rust-analyzer", "target", "release", "rust-analyzer"),
    args: [],
  };
}

const analyzer = rustCommand();

function runAnalyzer(code, language, fileName) {
  const started = performance.now();
  const child = spawnSync(
    analyzer.command,
    analyzer.args,
    {
      cwd: root,
      input: JSON.stringify({ code, language, fileName }),
      encoding: "utf8",
      timeout: 3_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(
      `Rust analyzer failed (${child.status}): ${child.stderr || "no stderr"}`,
    );
  }
  return {
    report: JSON.parse(child.stdout),
    wallMs: performance.now() - started,
  };
}

function benchmarkTokens(rawCodeOrDiff, rustResult) {
  const standardPrompt = `You are a senior code reviewer. Analyze the entire code or diff below for security vulnerabilities, correctness, reliability, concurrency problems, performance, maintainability, and style. Explain each issue, its impact, affected location, and provide a corrected complete code snippet.\n\n${rawCodeOrDiff}`;
  const standardToolTokens = encoding.encode(standardPrompt).length;
  const staticFindings = rustResult.findings;
  const tinySnippet = standardToolTokens < 180 && staticFindings.length === 0;
  const compactBody = tinySnippet
    ? rustResult.optimizedContext
    : `Static findings: ${JSON.stringify(staticFindings)}\nChanged code context:\n${rustResult.optimizedContext}`;
  const compactTokens = encoding.encode(`${compactSystemPrompt}\n${compactBody}`).length;
  const polypulseTokens = rustResult.requiresLlm
    ? Math.min(standardToolTokens, compactTokens)
    : 0;
  return {
    standardToolTokens,
    polypulseTokens,
    reductionPercent:
      standardToolTokens === 0
        ? 0
        : ((standardToolTokens - polypulseTokens) / standardToolTokens) * 100,
  };
}

function makeMultiFileDiff() {
  const files = [];
  for (let fileIndex = 1; fileIndex <= 5; fileIndex += 1) {
    const fileName = `src/services/feature-${fileIndex}.ts`;
    const additions = [];
    for (let functionIndex = 1; functionIndex <= 4; functionIndex += 1) {
      additions.push(
        `export function configure${fileIndex}_${functionIndex}(input: Record<string, unknown>) {`,
        "  return buildConfiguration(input, {",
      );
      for (let option = 1; option <= 21; option += 1) {
        additions.push(`    option${String(option).padStart(2, "0")}: true,`);
      }
      additions.push("  });", "}");
    }
    const diff = [
      `diff --git a/${fileName} b/${fileName}`,
      "index 1111111..2222222 100644",
      `--- a/${fileName}`,
      `+++ b/${fileName}`,
      "@@ -1,2 +1,101 @@",
      " export function existingHandler(input: string) {",
      "-  return oldTransform(input);",
      ...additions.map((line) => `+${line}`),
    ].join("\n");
    files.push({ fileName, language: "typescript", code: diff });
  }
  return files;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function runScenario(name, source, files) {
  const wallTimes = [];
  const rustTimes = [];
  let lastReports = [];
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    const started = performance.now();
    lastReports = files.map((file) => runAnalyzer(file.code, file.language, file.fileName));
    wallTimes.push(performance.now() - started);
    rustTimes.push(
      lastReports.reduce((total, { report }) => total + report.executionTimeMs, 0),
    );
  }

  const reports = lastReports.map(({ report }) => report);
  const combined = {
    findings: reports.flatMap((report) => report.findings),
    optimizedContext: reports
      .map((report) => report.optimizedContext)
      .filter(Boolean)
      .join("\n\n"),
    requiresLlm: reports.some((report) => report.requiresLlm),
  };
  const tokens = benchmarkTokens(source, combined);
  return {
    scenario: name,
    ...tokens,
    reductionPercent: Number(tokens.reductionPercent.toFixed(1)),
    medianAnalyzerWallMs: Number(median(wallTimes).toFixed(3)),
    medianRustReportedMs: Number(median(rustTimes).toFixed(3)),
    runs: repetitions,
    analyzerProcessesPerRun: files.length,
  };
}

const multiFileDiff = makeMultiFileDiff();
const multiFileRaw = multiFileDiff.map((file) => file.code).join("\n");
const secretCode = 'const API_KEY = "sk-smokeBenchmarkKey1234567890";';
const tinyCode = "export function normalize(input: string) { return input.trim(); }";

const results = [
  runScenario("500-line multi-file PR diff", multiFileRaw, multiFileDiff),
  runScenario(
    "Hardcoded secret snippet",
    secretCode,
    [{ code: secretCode, language: "typescript", fileName: "src/config.ts" }],
  ),
  runScenario(
    "Clean tiny snippet",
    tinyCode,
    [{ code: tinyCode, language: "typescript", fileName: "src/tiny.ts" }],
  ),
];

console.log(
  JSON.stringify(
    {
      tokenizer: "cl100k_base",
      repetitions,
      results,
    },
    null,
    2,
  ),
);
