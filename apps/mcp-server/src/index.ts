#!/usr/bin/env node

// @ts-ignore Node built-ins are declared by the MCP runtime; this keeps the editor type-checking the module in environments without @types/node.
import { execFile, spawn } from "node:child_process";
// @ts-ignore Node built-ins are declared by the MCP runtime; this keeps the editor type-checking the module in environments without @types/node.
import { promisify } from "node:util";
// @ts-ignore Node built-ins are declared by the MCP runtime; this keeps the editor type-checking the module in environments without @types/node.
import path from "node:path";
// @ts-ignore Node built-ins are declared by the MCP runtime; this keeps the editor type-checking the module in environments without @types/node.
import { chmod, realpath, readFile } from "node:fs/promises";
// @ts-ignore Node built-ins are declared by the MCP runtime; this keeps the editor type-checking the module in environments without @types/node.
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { installMcp, printInstallHelp } from "./install.js";

interface NodeProcess {
  env: Record<string, string | undefined>;
  platform: string;
  argv: string[];
  cwd(): string;
}

interface NodeBuffer {
  byteLength(input: string, encoding?: string): number;
}

interface PolyPulseNodeGlobal {
  process: NodeProcess;
  Buffer: NodeBuffer;
}

interface RustAnalyzerTarget {
  command: string;
  args: string[];
  cwd: string;
}

interface AnalyzerInput {
  code: string;
  language: string;
  fileName: string;
}

interface LocalDiffResult {
  fileName: string;
  report: unknown;
}

const nodeGlobal: PolyPulseNodeGlobal = globalThis as unknown as PolyPulseNodeGlobal;

const execFileAsync = promisify(execFile);
const MAX_SCAN_BYTES = 1_000_000;
const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

async function findRepoRoot(start: string): Promise<string> {
  return realpath(nodeGlobal.process.env.POLYPULSE_REPO_ROOT ?? start);
}

let repoRoot = "";

function rustBinaryPath(): string {
  const configured = nodeGlobal.process.env.RUST_ANALYZER_PATH?.trim();
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.resolve(repoRoot, configured);
  }
  const binaryName =
    nodeGlobal.process.platform === "win32"
      ? "rust-analyzer.exe"
      : "rust-analyzer";
  return path.join(packageRoot, "bin", binaryName);
}

function rustCommand(): { command: string; args: string[]; cwd: string } {
  const binary = rustBinaryPath();
  const configured = nodeGlobal.process.env.RUST_ANALYZER_PATH?.trim();
  const wslBinary =
    nodeGlobal.process.platform === "win32" &&
    configured &&
    /^\/mnt\/[a-z]\//i.test(configured)
      ? configured.replace(/\\/g, "/")
      : undefined;
  if (wslBinary) {
    return {
      command: "wsl",
      args: ["--exec", wslBinary],
      cwd: repoRoot,
    };
  }
  return {
    command: binary,
    args: [],
    cwd: repoRoot,
  };
}

async function runAnalyzer(
  code: string,
  language: string,
  fileName: string,
): Promise<string> {
  if (nodeGlobal.Buffer.byteLength(code, "utf8") > MAX_SCAN_BYTES) {
    throw new Error("Input exceeds the 1 MB analyzer limit.");
  }
  const target = rustCommand();
  if (
    nodeGlobal.process.platform !== "win32" &&
    !nodeGlobal.process.env.RUST_ANALYZER_PATH?.trim()
  ) {
    await chmod(target.command, 0o755);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(target.command, target.args, {
      cwd: target.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (exitCode: number) => {
      if (exitCode !== 0) {
        reject(new Error(`Rust analyzer exited ${exitCode}: ${stderr || "unknown error"}`));
        return;
      }
      resolve(stdout);
    });
    child.stdin.end(JSON.stringify({ code, language, fileName }), "utf8");
  });
}

async function gitDiffHead(): Promise<string> {
  const { stdout } = await execFileAsync("git", ["diff", "--no-ext-diff", "HEAD", "--"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: MAX_SCAN_BYTES + 1,
    windowsHide: true,
  });
  if (!stdout.trim()) return "";
  return stdout;
}

function languageFromFile(fileName: string): string | undefined {
  const extension = fileName?.split(".").pop()?.toLowerCase();
  const languages: Record<string, string> = {
    js: "javascript",
    jsx: "javascript",
    ts: "typescript",
    tsx: "typescript",
    rs: "rust",
    py: "python",
    go: "go",
    java: "java",
    c: "c",
    h: "c",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    cs: "csharp",
  };
  return extension ? languages[extension] : undefined;
}

async function resolveRepoFile(inputPath: string): Promise<string> {
  const resolved = await realpath(path.resolve(repoRoot, inputPath));
  const relative = path.relative(repoRoot, resolved);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("File path must resolve to a file inside the configured repository.");
  }
  return resolved;
}

const cliArgs = nodeGlobal.process.argv.slice(2);
if (cliArgs[0] === "install") {
  if (cliArgs.includes("--help") || cliArgs.includes("-h")) {
    printInstallHelp();
  } else {
    await installMcp(cliArgs.slice(1));
  }
} else {
  repoRoot = await findRepoRoot(nodeGlobal.process.cwd());
  const server = new McpServer({
    name: "polypulse-local-auditor",
    version: "0.1.0",
  });

server.tool(
  "polypulse_audit_local_diff",
  "Run the Rust static analyzer against local uncommitted changes from git diff HEAD.",
  {},
  async () => {
    const diff = await gitDiffHead();
    if (!diff) {
      return {
        content: [{ type: "text", text: "No uncommitted changes relative to HEAD." }],
      };
    }
    const fileDiffs = diff.split(/(?=^diff --git )/m);
    const results: Array<{ fileName: string; report: unknown }> = [];
    for (const fileDiff of fileDiffs) {
      const header = fileDiff
        .split(/\r?\n/)
        .find((line) => line.startsWith("+++ b/"));
      const fileName = header?.slice("+++ b/".length);
      if (!fileName || fileName === "/dev/null") continue;
      const language = languageFromFile(fileName);
      if (!language) continue;
      results.push({
        fileName,
        report: JSON.parse(await runAnalyzer(fileDiff, language, fileName)),
      });
    }
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ filesScanned: results.length, results }, null, 2),
        },
      ],
    };
  },
);

server.tool(
  "polypulse_scan_file",
  "Scan a source file inside the configured repository using the Rust analyzer.",
  { filePath: z.string().min(1) },
  async ({ filePath }) => {
    const absolutePath = await resolveRepoFile(filePath);
    const contents = await readFile(absolutePath, "utf8");
    const extension = path.extname(absolutePath).slice(1).toLowerCase();
    const language = languageFromFile(`file.${extension}`);
    if (!language) throw new Error(`Unsupported source extension: .${extension || "(none)"}`);
    const report = await runAnalyzer(
      contents,
      language,
      path.relative(repoRoot, absolutePath),
    );
    return { content: [{ type: "text", text: report }] };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
}
