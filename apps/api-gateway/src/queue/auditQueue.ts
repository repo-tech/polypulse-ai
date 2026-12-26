import "dotenv/config";
import { spawn } from "node:child_process";
import path from "node:path";
import { Worker, Queue } from "bullmq";
import { Redis } from "ioredis";
import { generateText } from "ai";
import { openai } from "@ai-sdk/openai";
import { tracer, startTelemetry, shutdownTelemetry } from "../telemetry.js";

export const AUDIT_QUEUE_NAME = "pr-audit-queue";

export interface AuditInput {
  code: string;
  language: string;
  fileName: string;
  source?: "manual" | "github";
}

export interface RustFinding {
  rule: string;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  line: number;
  column: number;
  snippet: string;
}

export interface RustReport {
  findings: RustFinding[];
  complexityScore: number;
  executionTimeMs: number;
  linesAnalyzed: number;
}

export interface AiReview {
  summary: string;
  findings: Array<{
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    detail: string;
    autoFix?: string;
  }>;
  autoFix: string;
  mock: boolean;
  tokensSaved?: number;
  llmReviewDurationMs: number;
}

export interface AuditJobResult {
  rust: RustReport;
  ai: AiReview;
  completedAt: string;
}

const redisHost = process.env.REDIS_HOST ?? "127.0.0.1";
const redisPort = Number(process.env.REDIS_PORT ?? "6379");
const redisPassword = process.env.REDIS_PASSWORD || undefined;

export const producerRedisConnection = new Redis({
  host: redisHost,
  port: redisPort,
  password: redisPassword,
  maxRetriesPerRequest: 1,
  enableReadyCheck: false,
});

export const workerRedisConnection = new Redis({
  host: redisHost,
  port: redisPort,
  password: redisPassword,
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const auditQueue = new Queue<AuditInput>(AUDIT_QUEUE_NAME, {
  connection: producerRedisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 2000 },
    removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
    removeOnFail: { age: 7 * 24 * 60 * 60, count: 5000 },
  },
});

function monorepoRoot(): string {
  const cwd = process.cwd();
  return path.basename(cwd) === "api-gateway"
    ? path.resolve(cwd, "..", "..")
    : cwd;
}

function resolveRustCommand(): { command: string; args: string[]; cwd: string } {
  const root = monorepoRoot();
  const configured = process.env.RUST_ANALYZER_PATH?.trim();

  if (process.platform === "win32") {
    const windowsBinary =
      configured && path.isAbsolute(configured)
        ? configured
        : path.resolve(root, configured || "apps/rust-analyzer/target/release/rust-analyzer");
    const driveMatch = /^([A-Za-z]):[\\/](.*)$/.exec(windowsBinary);
    if (!driveMatch) {
      throw new Error(`Cannot convert Windows Rust binary path to WSL: ${windowsBinary}`);
    }
    const linuxBinary =
      `/mnt/${driveMatch[1]!.toLowerCase()}/${driveMatch[2]!.replace(/\\/g, "/")}`;
    return { command: "wsl", args: [linuxBinary], cwd: root };
  }

  const binary =
    configured ||
    path.resolve(root, "apps/rust-analyzer/target/release/rust-analyzer");
  return { command: binary, args: [], cwd: root };
}

export async function runRustAnalyzer(code: string): Promise<RustReport> {
  const resolver = resolveRustCommand();

  return tracer.startActiveSpan("rust_scan_duration", async (span) => {
    const started = Date.now();
    try {
      return await new Promise<RustReport>((resolve, reject) => {
        const child = spawn(resolver.command, resolver.args, {
          cwd: resolver.cwd,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error) => reject(error));
        child.on("close", (exitCode) => {
          if (exitCode !== 0) {
            reject(
              new Error(
                `Rust analyzer exited with code ${exitCode}: ${stderr || "unknown error"}`,
              ),
            );
            return;
          }

          try {
            const report = JSON.parse(stdout) as RustReport;
            span.setAttribute("rust.findings_count", report.findings.length);
            span.setAttribute("rust.complexity_score", report.complexityScore);
            span.setAttribute("rust.reported_duration_ms", report.executionTimeMs);
            resolve(report);
          } catch (error) {
            reject(new Error(`Invalid Rust analyzer JSON: ${String(error)}; ${stdout}`));
          }
        });

        child.stdin.end(code, "utf8");
      });
    } finally {
      span.setAttribute("rust.wall_duration_ms", Date.now() - started);
      span.end();
    }
  });
}

function mockReview(
  input: AuditInput,
  rust: RustReport,
): Omit<AiReview, "llmReviewDurationMs"> {
  const findings = rust.findings.slice(0, 8).map((finding) => ({
    severity: finding.severity,
    title: finding.message,
    detail: `${finding.rule} detected at ${finding.line}:${finding.column}.`,
  }));

  if (findings.length === 0) {
    findings.push({
      severity: "low",
      title: "No obvious static findings",
      detail: "Mock review completed; configure OPENAI_API_KEY for deep semantic analysis.",
    });
  }

  return {
    summary: `Mock review for ${input.fileName}: ${rust.findings.length} static finding(s), complexity score ${rust.complexityScore}.`,
    findings,
    autoFix:
      findings.length === 0
        ? input.code
        : "// Review the highlighted finding(s) and apply the suggested fix in your IDE.",
    mock: true,
    tokensSaved: rust.findings.length * 650,
  };
}

export async function runAiReview(
  input: AuditInput,
  rust: RustReport,
): Promise<AiReview> {
  return tracer.startActiveSpan("llm_review_duration", async (span) => {
    const started = performance.now();
    try {
      if (!process.env.OPENAI_API_KEY) {
        return {
          ...mockReview(input, rust),
          llmReviewDurationMs: performance.now() - started,
        };
      }

      const prompt = `Review the following ${input.language} code after a Rust static pre-scan.
Rust report:
${JSON.stringify(rust, null, 2)}

Code:
\`\`\`${input.language}
${input.code}
\`\`\`

Return only strict JSON with this shape:
{
  "summary": "string",
  "findings": [{"severity":"low|medium|high|critical","title":"string","detail":"string","autoFix":"optional string"}],
  "autoFix": "complete optimized replacement snippet"
}`;

      const result = await generateText({
        model: openai(process.env.OPENAI_MODEL ?? "gpt-4o-mini"),
        prompt,
        temperature: 0,
      });

      span.setAttribute("llm.usage.total_tokens", result.usage.totalTokens);

      const parsed = JSON.parse(result.text) as Omit<AiReview, "mock">;
      return {
        ...parsed,
        mock: false,
        tokensSaved: Math.max(0, rust.findings.length * 650),
        llmReviewDurationMs: performance.now() - started,
      };
    } finally {
      span.setAttribute("llm.wall_duration_ms", performance.now() - started);
      span.end();
    }
  });
}

export const auditWorker = new Worker<AuditInput>(
  AUDIT_QUEUE_NAME,
  async (job) => {
    await job.updateProgress({ phase: "rust-scan", progress: 20 });
    const rust = await runRustAnalyzer(job.data.code);

    await job.updateProgress({
      phase: "llm-review",
      progress: 65,
      findingsCount: rust.findings.length,
    });
    const ai = await runAiReview(job.data, rust);

    await job.updateProgress({ phase: "completed", progress: 100 });
    return {
      rust,
      ai,
      completedAt: new Date().toISOString(),
    };
  },
  {
    connection: workerRedisConnection,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? "4"),
  },
);
