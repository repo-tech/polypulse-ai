import "dotenv/config";
import { EventEmitter, setMaxListeners } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { Queue, QueueEvents, Worker } from "bullmq";
import { Redis } from "ioredis";
import { generateObject, jsonSchema } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { tracer } from "../telemetry.js";
import { runChildProcess } from "../services/childProcess.js";
import {
  COMPACT_REVIEW_SYSTEM_PROMPT,
  benchmarkTokens,
  buildCompactReviewPrompt,
  type TokenBenchmark,
} from "../services/tokenBenchmark.js";
import {
  buildTargetedStaticFix,
  staticFixSuggestion,
  type StaticFixContext,
} from "../services/staticFix.js";
import {
  ensureRunnableAutoFix,
  shouldSkipAiReview,
} from "../services/aiReviewPolicy.js";

export const AUDIT_QUEUE_NAME = "pr-audit-queue";

export interface AuditInput {
  code: string;
  language: string;
  fileName: string;
  files?: AuditFileInput[];
  source?: "manual" | "github";
  prUrl?: string;
}

export type AiProvider = "openai" | "groq" | "openrouter" | "ollama";

export interface AiRequestConfig {
  provider: AiProvider;
  model: string;
  apiKey?: string;
}

export interface AuditFileInput {
  code: string;
  language: string;
  fileName: string;
}

export interface RustFinding {
  rule: string;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  line: number;
  column: number;
  snippet: string;
  fileName?: string;
}

export interface RustReport {
  findings: RustFinding[];
  complexityScore: number;
  executionTimeMs: number;
  linesAnalyzed: number;
  language: string;
  fileName: string;
  fileNames?: string[];
  optimizedContext: string;
  requiresLlm: boolean;
}

export interface AiReview {
  summary: string;
  findings: Array<{
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    detail: string;
    line?: number;
    column?: number;
    rule?: string;
    fileName?: string;
    autoFix?: string;
  }>;
  autoFix: string;
  suggestedAutoFix?: string;
  mock: boolean;
  tokensSaved?: number;
  llmReviewDurationMs: number;
  staticOnly?: boolean;
}

export interface AuditJobResult {
  rust: RustReport;
  ai: AiReview;
  benchmark: TokenBenchmark;
  completedAt: string;
}

interface StructuredAiReview {
  summary: string;
  findings: Array<{
    severity: "low" | "medium" | "high" | "critical";
    title: string;
    detail: string;
    fileName: string;
    line: number;
    column: number;
    autoFix?: string;
  }>;
  suggestedAutoFix: string;
}

const AI_REVIEW_SCHEMA = jsonSchema<StructuredAiReview>({
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
          title: { type: "string" },
          detail: { type: "string" },
          fileName: { type: "string" },
          line: { type: "integer", minimum: 1 },
          column: { type: "integer", minimum: 1 },
          autoFix: { type: "string" },
        },
        required: ["severity", "title", "detail", "fileName", "line", "column"],
      },
    },
    suggestedAutoFix: { type: "string" },
  },
  required: ["summary", "findings", "suggestedAutoFix"],
});

const providerBaseUrls: Record<AiProvider, string | undefined> = {
  openai: undefined,
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  ollama: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434/v1",
};

const redisHost = process.env.REDIS_HOST ?? "127.0.0.1";
const redisPort = Number(process.env.REDIS_PORT ?? "6379");
const redisPassword = process.env.REDIS_PASSWORD || undefined;
const REDIS_PING_TIMEOUT_MS = 500;
const MAX_IN_MEMORY_JOBS = 1_000;
const MEMORY_COMPLETED_RETENTION_MS = 24 * 60 * 60 * 1_000;
const MEMORY_FAILED_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const MEMORY_ATTEMPTS = 3;
const MEMORY_BACKOFF_MS = 2_000;

export type QueueMode = "redis-bullmq" | "in-memory-fallback";
export type AuditProgress = {
  phase: "queued" | "rust-scan" | "ai-review" | "completed";
  progress: number;
  findingsCount?: number;
};

export interface InMemoryAuditJob {
  id: string;
  status: "waiting" | "active" | "completed" | "failed";
  progress: AuditProgress;
  attemptsMade: number;
  failedReason?: string;
  returnvalue?: AuditJobResult;
  createdAt: number;
  finishedAt?: number;
}

type ProgressUpdater = (progress: AuditProgress) => Promise<void>;

let activeQueueMode: QueueMode = "in-memory-fallback";
const inMemoryJobs = new Map<string, InMemoryAuditJob>();
const memoryRetryTimers = new Set<ReturnType<typeof setTimeout>>();
export const inMemoryAuditEvents = new EventEmitter();
setMaxListeners(0, inMemoryAuditEvents);

function createQueueRedisConnection(maxRetriesPerRequest: number | null): Redis {
  return new Redis({
    host: redisHost,
    port: redisPort,
    password: redisPassword,
    maxRetriesPerRequest,
    connectTimeout: 1_000,
    retryStrategy: (attempt) => Math.min(attempt * 250, 2_000),
    enableReadyCheck: false,
  });
}

export const producerRedisConnection = createQueueRedisConnection(1);
export const workerRedisConnection = createQueueRedisConnection(null);
export const queueEventsRedisConnection = createQueueRedisConnection(null);

for (const connection of [
  producerRedisConnection,
  workerRedisConnection,
  queueEventsRedisConnection,
]) {
  connection.on("error", () => undefined);
}

export const auditQueue = new Queue<AuditInput>(AUDIT_QUEUE_NAME, {
  connection: producerRedisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 2000 },
    removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
    removeOnFail: { age: 7 * 24 * 60 * 60, count: 5000 },
  },
});

export const auditQueueEvents = new QueueEvents(AUDIT_QUEUE_NAME, {
  connection: queueEventsRedisConnection,
});

auditQueue.on("error", () => undefined);
auditQueueEvents.on("error", () => undefined);

export async function refreshQueueMode(): Promise<QueueMode> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const ping = producerRedisConnection
    .ping()
    .then((result) => result === "PONG")
    .catch(() => false);
  const deadline = new Promise<boolean>((resolve) => {
    timeout = setTimeout(() => resolve(false), REDIS_PING_TIMEOUT_MS);
  });

  try {
    activeQueueMode =
      (await Promise.race([ping, deadline]))
        ? "redis-bullmq"
        : "in-memory-fallback";
    return activeQueueMode;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function getInMemoryAuditJob(jobId: string): InMemoryAuditJob | undefined {
  return inMemoryJobs.get(jobId);
}

export const ephemeralAiConfigs = new Map<string, AiRequestConfig>();

function monorepoRoot(): string {
  const cwd = process.cwd();
  return path.basename(cwd) === "api-gateway"
    ? path.resolve(cwd, "..", "..")
    : cwd;
}

function toWslPath(windowsPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath);
  if (!match) {
    if (windowsPath.startsWith("/")) return windowsPath;
    throw new Error(`Cannot convert Rust analyzer path to WSL: ${windowsPath}`);
  }
  return `/mnt/${match[1]!.toLowerCase()}/${match[2]!.replace(/\\/g, "/")}`;
}

function resolveRustCommand(): { command: string; args: string[]; cwd: string } {
  const root = monorepoRoot();
  const configured = process.env.RUST_ANALYZER_PATH?.trim();

  if (process.platform === "win32") {
    const defaultWindowsBinary = path.resolve(
      root,
      "apps/rust-analyzer/target/release/rust-analyzer.exe",
    );
    const bundledWindowsBinary = path.resolve(
      root,
      "apps/mcp-server/bin/rust-analyzer.exe",
    );
    const configuredWindowsBinary = configured
      ? path.isAbsolute(configured)
        ? configured
        : path.resolve(root, configured)
      : undefined;
    const nativeCandidates = [
      ...(configuredWindowsBinary?.toLowerCase().endsWith(".exe")
        ? [configuredWindowsBinary]
        : []),
      defaultWindowsBinary,
      bundledWindowsBinary,
    ];
    const nativeBinary = nativeCandidates.find((candidate) => existsSync(candidate));
    if (nativeBinary) {
      return { command: nativeBinary, args: [], cwd: root };
    }

    const fallbackBinary =
      configuredWindowsBinary && !configuredWindowsBinary.toLowerCase().endsWith(".exe")
        ? configuredWindowsBinary
        : path.resolve(root, "apps/rust-analyzer/target/release/rust-analyzer");
    return { command: "wsl", args: [toWslPath(fallbackBinary)], cwd: root };
  }

  const binary =
    configured ||
    path.resolve(root, "apps/rust-analyzer/target/release/rust-analyzer");
  return { command: binary, args: [], cwd: root };
}

export async function runRustAnalyzer(input: AuditInput): Promise<RustReport> {
  const resolver = resolveRustCommand();

  return tracer.startActiveSpan("rust_scan_duration", async (span) => {
    const started = Date.now();
    try {
      const { stdout, stderr } = await runChildProcess({
        ...resolver,
        timeoutMs: 3_000,
        payload: JSON.stringify({
          code: input.code,
          language: input.language,
          fileName: input.fileName,
        }),
      });
      try {
        const report = JSON.parse(stdout) as RustReport;
        span.setAttribute("rust.findings_count", report.findings.length);
        span.setAttribute("rust.complexity_score", report.complexityScore);
        span.setAttribute("rust.reported_duration_ms", report.executionTimeMs);
        return report;
      } catch (error) {
        throw new Error(
          `Invalid Rust analyzer JSON: ${String(error)}; stderr: ${stderr || "none"}; stdout: ${stdout}`,
        );
      }
    } finally {
      span.setAttribute("rust.wall_duration_ms", Date.now() - started);
      span.end();
    }
  });
}

async function runRustForAudit(input: AuditInput): Promise<RustReport> {
  if (!input.files?.length) return runRustAnalyzer(input);

  const reports: RustReport[] = [];
  for (let index = 0; index < input.files.length; index += 4) {
    const batch = input.files.slice(index, index + 4);
    reports.push(
      ...(await Promise.all(
        batch.map((file) => runRustAnalyzer({ ...file, source: input.source })),
      )),
    );
  }

  return {
    findings: reports.flatMap((report) =>
      report.findings.map((finding) => ({
        ...finding,
        fileName: report.fileName,
      })),
    ),
    complexityScore: reports.reduce((score, report) => score + report.complexityScore, 0),
    executionTimeMs: reports.reduce((duration, report) => duration + report.executionTimeMs, 0),
    linesAnalyzed: reports.reduce((lineCount, report) => lineCount + report.linesAnalyzed, 0),
    language: input.language,
    fileName: input.fileName,
    fileNames: reports.map((report) => report.fileName),
    optimizedContext: reports
      .filter((report) => report.optimizedContext)
      .map((report) => report.optimizedContext)
      .join("\n\n"),
    requiresLlm: reports.some((report) => report.requiresLlm),
  };
}

function mockReview(
  input: AuditInput,
  rust: RustReport,
): Omit<AiReview, "llmReviewDurationMs"> {
  const fixContext = staticFixContext(input);
  const findings: AiReview["findings"] = rust.findings.slice(0, 8).map((finding) => ({
    severity: finding.severity,
    title: finding.message,
    detail: `${finding.fileName ?? input.fileName}:${finding.line}:${finding.column} · ${finding.rule}.`,
    rule: finding.rule,
    fileName: finding.fileName,
    autoFix:
      buildTargetedStaticFix([finding], fixContext) ||
      staticFixSuggestion(finding.rule),
  }));

  if (findings.length === 0) {
    findings.push({
      severity: "low",
      title: "No obvious static findings",
      detail: "Mock review completed; configure AI Settings or OPENAI_API_KEY for semantic analysis.",
    });
  }

  const suggestedAutoFix =
    buildTargetedStaticFix(rust.findings, fixContext) ||
    "No replacement code is needed because no actionable static finding was reported.";

  return {
    summary: `Mock review for ${input.fileName}: ${rust.findings.length} static finding(s), complexity score ${rust.complexityScore}.`,
    findings,
    autoFix: suggestedAutoFix,
    suggestedAutoFix,
    mock: true,
    tokensSaved: rust.findings.length * 650,
  };
}

function staticFixContext(input: AuditInput): StaticFixContext {
  return {
    defaultFileName: input.fileName,
    defaultLanguage: input.language,
    defaultCode: input.code,
    files: input.files,
  };
}

export async function runAiReview(
  input: AuditInput,
  rust: RustReport,
  requestConfig?: AiRequestConfig,
): Promise<AiReview> {
  return tracer.startActiveSpan("llm_review_duration", async (span) => {
    const started = performance.now();
    try {
      const config =
        requestConfig ??
        (process.env.OPENAI_API_KEY
          ? {
              provider: "openai" as const,
              model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
              apiKey: process.env.OPENAI_API_KEY,
            }
          : undefined);
      const apiKey =
        config?.apiKey ??
        (config?.provider === "openai" ? process.env.OPENAI_API_KEY : undefined) ??
        (config?.provider === "ollama" ? "ollama" : undefined);
      if (config && !apiKey) {
        throw new Error(`An API key is required for the ${config.provider} provider.`);
      }
      const hasLiveProvider = Boolean(config);

      if (shouldSkipAiReview(rust.requiresLlm, hasLiveProvider)) {
        const fixContext = staticFixContext(input);
        const suggestedAutoFix =
          buildTargetedStaticFix(rust.findings, fixContext) ||
          "No replacement code is needed because no actionable static finding was reported.";
        return {
          summary: `Static analysis completed for ${input.fileName}; no semantic LLM review was necessary.`,
          findings: rust.findings.map((finding) => ({
            severity: finding.severity,
            title: finding.message,
            detail: `${finding.fileName ?? input.fileName}:${finding.line}:${finding.column} · ${finding.rule}.`,
            rule: finding.rule,
            fileName: finding.fileName,
            autoFix:
              buildTargetedStaticFix([finding], fixContext) ||
              staticFixSuggestion(finding.rule),
          })),
          autoFix: suggestedAutoFix,
          suggestedAutoFix,
          mock: false,
          staticOnly: true,
          tokensSaved: 0,
          llmReviewDurationMs: performance.now() - started,
        };
      }

      if (!config) {
        return {
          ...mockReview(input, rust),
          llmReviewDurationMs: performance.now() - started,
        };
      }

      const provider = createOpenAI({
        apiKey,
        baseURL: providerBaseUrls[config.provider],
      });
      const result = await generateObject<StructuredAiReview>({
        model: provider(config.model),
        schema: AI_REVIEW_SCHEMA,
        system: COMPACT_REVIEW_SYSTEM_PROMPT,
        prompt: buildCompactReviewPrompt(rust),
        temperature: 0,
      });

      span.setAttribute("llm.usage.total_tokens", result.usage.totalTokens);

      const deterministicFix = buildTargetedStaticFix(
        rust.findings,
        staticFixContext(input),
      );
      const modelFix = result.object.suggestedAutoFix.trim();
      const suggestedAutoFix = ensureRunnableAutoFix(
        modelFix,
        input.language,
        deterministicFix,
      );

      return {
        ...result.object,
        suggestedAutoFix,
        autoFix: suggestedAutoFix,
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

async function runAuditPipeline(
  input: AuditInput,
  jobId: string,
  updateProgress: ProgressUpdater,
): Promise<AuditJobResult> {
  await updateProgress({ phase: "rust-scan", progress: 20 });
  const rust = await runRustForAudit(input);

  await updateProgress({
    phase: "ai-review",
    progress: 65,
    findingsCount: rust.findings.length,
  });
  const ai = await runAiReview(input, rust, ephemeralAiConfigs.get(jobId));
  const benchmark = benchmarkTokens(input.code, {
    ...rust,
    requiresLlm: !ai.mock && !ai.staticOnly,
    staticFindings: rust.findings,
  });

  await updateProgress({ phase: "completed", progress: 100 });
  return {
    rust,
    ai,
    benchmark,
    completedAt: new Date().toISOString(),
  };
}

function pruneInMemoryJobs(): void {
  const now = Date.now();
  for (const [jobId, job] of inMemoryJobs) {
    if (!job.finishedAt) continue;
    const retention =
      job.status === "completed"
        ? MEMORY_COMPLETED_RETENTION_MS
        : MEMORY_FAILED_RETENTION_MS;
    if (now - job.finishedAt > retention) inMemoryJobs.delete(jobId);
  }

  if (inMemoryJobs.size < MAX_IN_MEMORY_JOBS) return;
  const terminalJobs = [...inMemoryJobs.values()]
    .filter((job) => job.finishedAt !== undefined)
    .sort((left, right) => left.finishedAt! - right.finishedAt!);
  while (inMemoryJobs.size >= MAX_IN_MEMORY_JOBS && terminalJobs.length > 0) {
    const oldest = terminalJobs.shift();
    if (oldest) inMemoryJobs.delete(oldest.id);
  }
  if (inMemoryJobs.size >= MAX_IN_MEMORY_JOBS) {
    throw new Error("In-memory audit queue is full; try again later.");
  }
}

function emitMemoryJobEvent(
  event: "waiting" | "active" | "progress" | "completed" | "failed",
  jobId: string,
): void {
  inMemoryAuditEvents.emit(event, { jobId });
}

async function processInMemoryAudit(
  jobId: string,
  input: AuditInput,
): Promise<void> {
  const job = inMemoryJobs.get(jobId);
  if (!job) return;

  job.status = "active";
  job.failedReason = undefined;
  emitMemoryJobEvent("active", jobId);
  try {
    job.returnvalue = await runAuditPipeline(input, jobId, async (progress) => {
      job.progress = progress;
      emitMemoryJobEvent("progress", jobId);
    });
    job.status = "completed";
    job.finishedAt = Date.now();
    ephemeralAiConfigs.delete(jobId);
    emitMemoryJobEvent("completed", jobId);
  } catch (error) {
    job.attemptsMade += 1;
    job.failedReason = error instanceof Error ? error.message : String(error);
    if (job.attemptsMade < MEMORY_ATTEMPTS) {
      job.status = "waiting";
      job.progress = { phase: "queued", progress: 0 };
      emitMemoryJobEvent("waiting", jobId);
      const delay = MEMORY_BACKOFF_MS * 2 ** (job.attemptsMade - 1);
      const timer = setTimeout(() => {
        memoryRetryTimers.delete(timer);
        void processInMemoryAudit(jobId, input);
      }, delay);
      memoryRetryTimers.add(timer);
      return;
    }

    job.status = "failed";
    job.finishedAt = Date.now();
    ephemeralAiConfigs.delete(jobId);
    emitMemoryJobEvent("failed", jobId);
  }
}

function enqueueInMemoryAudit(jobId: string, input: AuditInput): void {
  pruneInMemoryJobs();
  const job: InMemoryAuditJob = {
    id: jobId,
    status: "waiting",
    progress: { phase: "queued", progress: 0 },
    attemptsMade: 0,
    createdAt: Date.now(),
  };
  inMemoryJobs.set(jobId, job);
  emitMemoryJobEvent("waiting", jobId);
  setImmediate(() => void processInMemoryAudit(jobId, input));
}

export async function enqueueAuditJob(
  jobId: string,
  input: AuditInput,
): Promise<QueueMode> {
  if ((await refreshQueueMode()) === "redis-bullmq") {
    try {
      await auditQueue.add("audit", input, { jobId });
      return activeQueueMode;
    } catch (error) {
      if ((await refreshQueueMode()) === "redis-bullmq") throw error;
    }
  }

  enqueueInMemoryAudit(jobId, input);
  activeQueueMode = "in-memory-fallback";
  return activeQueueMode;
}

export function stopInMemoryQueue(): void {
  for (const timer of memoryRetryTimers) clearTimeout(timer);
  memoryRetryTimers.clear();
}

export const auditWorker = new Worker<AuditInput>(
  AUDIT_QUEUE_NAME,
  async (job) =>
    runAuditPipeline(job.data, String(job.id), (progress) =>
      job.updateProgress(progress),
    ),
  {
    connection: workerRedisConnection,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? "4"),
  },
);

auditWorker.on("error", () => undefined);

auditWorker.on("completed", (job) => {
  if (job.id) ephemeralAiConfigs.delete(String(job.id));
});

auditWorker.on("failed", (job) => {
  if (job?.id && job.attemptsMade >= (job.opts.attempts ?? 1)) {
    ephemeralAiConfigs.delete(String(job.id));
  }
});
