import "dotenv/config";
import crypto from "node:crypto";
import express, { type Request, type Response } from "express";
import cors from "cors";
import {
  AUDIT_QUEUE_NAME,
  auditQueue,
  auditQueueEvents,
  auditWorker,
  enqueueAuditJob,
  ephemeralAiConfigs,
  getInMemoryAuditJob,
  inMemoryAuditEvents,
  producerRedisConnection,
  queueEventsRedisConnection,
  refreshQueueMode,
  stopInMemoryQueue,
  workerRedisConnection,
  type AiProvider,
  type AiRequestConfig,
  type AuditInput,
  type InMemoryAuditJob,
} from "./queue/auditQueue.js";
import type { Job } from "bullmq";
import { dominantLanguage, parseGitHubDiff } from "./services/githubDiff.js";
import { startTelemetry, shutdownTelemetry } from "./telemetry.js";

await startTelemetry();

const app = express();
const AUDIT_ENQUEUE_TIMEOUT_MS = 2_000;
const MAX_AUDIT_INPUT_BYTES = 1_000_000;
const MAX_PR_FILES = 100;
const aiModels: Record<AiProvider, string[]> = {
  openai: ["gpt-4o-mini"],
  groq: ["llama-3.3-70b-versatile"],
  openrouter: ["meta-llama/llama-3.3-70b-instruct:free"],
  ollama: ["qwen2.5-coder:7b"],
};
const defaultAiModels: Record<AiProvider, string> = {
  openai: "gpt-4o-mini",
  groq: "llama-3.3-70b-versatile",
  openrouter: "meta-llama/llama-3.3-70b-instruct:free",
  ollama: "qwen2.5-coder:7b",
};

class AuditEnqueueTimeoutError extends Error {
  constructor() {
    super(`Audit enqueue timed out after ${AUDIT_ENQUEUE_TIMEOUT_MS} ms`);
    this.name = "AuditEnqueueTimeoutError";
  }
}

function parseAiRequestConfig(
  body: Record<string, unknown>,
): { config?: AiRequestConfig; error?: string } {
  const hasConfig = ["apiKey", "provider", "model"].some((key) =>
    Object.hasOwn(body, key),
  );
  if (!hasConfig) return {};

  const rawProvider = body.provider ?? "openai";
  if (
    typeof rawProvider !== "string" ||
    !["openai", "groq", "openrouter", "ollama"].includes(rawProvider)
  ) {
    return { error: "provider must be openai, groq, openrouter, or ollama" };
  }
  const provider = rawProvider as AiProvider;
  const model = body.model ?? defaultAiModels[provider];
  if (typeof model !== "string" || !aiModels[provider].includes(model)) {
    return { error: `model is not supported for the ${provider} provider` };
  }
  if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
    return { error: "apiKey must be a string" };
  }
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    return { error: "apiKey must be 512 characters or fewer and contain no line breaks" };
  }
  if (
    !apiKey &&
    provider !== "ollama" &&
    !(provider === "openai" && process.env.OPENAI_API_KEY)
  ) {
    return { error: `An API key is required for the ${provider} provider` };
  }

  return {
    config: {
      provider,
      model,
      ...(apiKey ? { apiKey } : {}),
    },
  };
}

app.use(cors({ origin: ["http://localhost:3000"] }));
app.use("/api/webhooks/github", express.raw({ type: "application/json", limit: "2mb" }));
app.use(express.json({ limit: "2mb" }));

app.get("/health", async (_request, response) => {
  const queueMode = await refreshQueueMode();
  const redisReady =
    queueMode === "redis-bullmq" && producerRedisConnection.status === "ready";
  response.json({
    status: redisReady ? "ok" : "degraded",
    queue: AUDIT_QUEUE_NAME,
    queueMode,
    redis: {
      host: process.env.REDIS_HOST ?? "127.0.0.1",
      port: Number(process.env.REDIS_PORT ?? "6379"),
      status: producerRedisConnection.status,
      ready: redisReady,
    },
    ai: {
      mode: process.env.OPENAI_API_KEY ? "live" : "mock",
      provider: process.env.OPENAI_API_KEY ? "openai" : null,
      model: process.env.OPENAI_API_KEY
        ? process.env.OPENAI_MODEL ?? "gpt-4o-mini"
        : null,
    },
  });
});

async function enqueueAudit(
  input: AuditInput,
  response: Response,
  aiConfig?: AiRequestConfig,
): Promise<void> {
  if (Buffer.byteLength(input.code, "utf8") > MAX_AUDIT_INPUT_BYTES) {
    response.status(413).json({ error: "code or diff exceeds 1 MB limit" });
    return;
  }
  const jobId = crypto.randomUUID();
  if (aiConfig) ephemeralAiConfigs.set(jobId, aiConfig);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const queueMode = await Promise.race([
      enqueueAuditJob(jobId, input),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new AuditEnqueueTimeoutError()),
          AUDIT_ENQUEUE_TIMEOUT_MS,
        );
      }),
    ]);
    response.status(202).json({ jobId, queueMode });
  } catch (error) {
    ephemeralAiConfigs.delete(jobId);
    if (error instanceof AuditEnqueueTimeoutError) {
      response.status(503).json({
        error: error.message,
        retryable: true,
      });
      return;
    }
    console.error("Failed to enqueue audit job:", error);
    response.status(503).json({ error: "Audit queue is unavailable" });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

app.post("/api/audit", async (request: Request, response: Response) => {
  const body = request.body as Partial<AuditInput> & Record<string, unknown>;
  if (typeof body.code !== "string" || body.code.length === 0) {
    response.status(400).json({ error: "code is required" });
    return;
  }
  const aiRequest = parseAiRequestConfig(body);
  if (aiRequest.error) {
    response.status(400).json({ error: aiRequest.error });
    return;
  }
  await enqueueAudit(
    {
      code: body.code,
      language: typeof body.language === "string" ? body.language : "text",
      fileName: typeof body.fileName === "string" ? body.fileName : "untitled.txt",
      source: "manual",
    },
    response,
    aiRequest.config,
  );
});

app.post("/api/audit/github-pr", async (request: Request, response: Response) => {
  const body = request.body as Record<string, unknown>;
  const { prUrl, githubToken } = body as {
    prUrl?: unknown;
    githubToken?: unknown;
  };
  const aiRequest = parseAiRequestConfig(body);
  if (aiRequest.error) {
    response.status(400).json({ error: aiRequest.error });
    return;
  }
  if (typeof prUrl !== "string") {
    response.status(400).json({ error: "prUrl must be a GitHub pull request URL" });
    return;
  }
  if (githubToken !== undefined && typeof githubToken !== "string") {
    response.status(400).json({ error: "githubToken must be a string" });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(prUrl);
  } catch {
    response.status(400).json({ error: "Invalid GitHub pull request URL" });
    return;
  }
  const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(parsedUrl.pathname);
  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.hostname !== "github.com" ||
    !match
  ) {
    response.status(400).json({
      error: "prUrl must match https://github.com/{owner}/{repo}/pull/{number}",
    });
    return;
  }
  const [, owner, repository, pullNumber] = match;
  if (!owner || !repository || !pullNumber) {
    response.status(400).json({ error: "Invalid GitHub pull request URL" });
    return;
  }
  const diffUrl = `https://github.com/${owner}/${repository}/pull/${pullNumber}.diff`;
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.v3.diff",
      "User-Agent": "PolyPulse-AI-Code-Auditor",
    };
    if (typeof githubToken === "string" && githubToken.length > 0) {
      headers.Authorization = `Bearer ${githubToken}`;
    }

    const diffResponse = await fetch(diffUrl, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!diffResponse.ok) {
      response.status(diffResponse.status === 404 ? 404 : 502).json({
        error: `GitHub returned ${diffResponse.status} while fetching the PR diff`,
      });
      return;
    }

    const diff = await diffResponse.text();
    if (!diff.trim()) {
      response.status(422).json({ error: "GitHub returned an empty pull request diff" });
      return;
    }
    if (Buffer.byteLength(diff, "utf8") > MAX_AUDIT_INPUT_BYTES) {
      response.status(413).json({ error: "Pull request diff exceeds 1 MB limit" });
      return;
    }

    const files = parseGitHubDiff(diff);
    if (files.length > MAX_PR_FILES) {
      response.status(413).json({
        error: `Pull request diff contains more than ${MAX_PR_FILES} supported source files`,
      });
      return;
    }
    const language = dominantLanguage(files);
    const primaryFile = files.find((file) => file.language === language);
    if (!language || !primaryFile) {
      response.status(422).json({
        error: "Pull request diff contains no supported source files",
      });
      return;
    }

    await enqueueAudit(
      {
        code: diff,
        files,
        language,
        fileName: primaryFile.fileName,
        source: "github",
        prUrl: parsedUrl.toString(),
      },
      response,
      aiRequest.config,
    );
  } catch (error) {
    console.error("Failed to fetch GitHub PR diff:", error);
    response.status(502).json({
      error:
        error instanceof Error && error.name === "TimeoutError"
          ? "Timed out while fetching GitHub PR diff"
          : "Unable to fetch GitHub PR diff",
    });
  }
});

app.get("/api/audit/:jobId", async (request: Request, response: Response) => {
  const rawJobId = request.params.jobId;
  if (typeof rawJobId !== "string") {
    response.status(400).json({ error: "jobId is required" });
    return;
  }
  const memoryJob = getInMemoryAuditJob(rawJobId);
  if (memoryJob) {
    response.json(inMemoryAuditJobSnapshot(memoryJob));
    return;
  }
  const job = await auditQueue.getJob(rawJobId);
  if (!job) {
    response.status(404).json({ error: "job not found" });
    return;
  }

  response.json(await auditJobSnapshot(job));
});

async function auditJobSnapshot(job: Job<AuditInput>) {
  const state = await job.getState();
  const status =
    state === "delayed" || state === "waiting" || state === "waiting-children"
      ? "waiting"
      : state;

  return {
    jobId: job.id,
    status,
    progress: job.progress,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason,
    result: status === "completed" ? job.returnvalue : undefined,
    rust: status === "completed" ? job.returnvalue?.rust : undefined,
    ai: status === "completed" ? job.returnvalue?.ai : undefined,
    benchmark: status === "completed" ? job.returnvalue?.benchmark : undefined,
  };
}

function inMemoryAuditJobSnapshot(job: InMemoryAuditJob) {
  return {
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason,
    result: job.status === "completed" ? job.returnvalue : undefined,
    rust: job.status === "completed" ? job.returnvalue?.rust : undefined,
    ai: job.status === "completed" ? job.returnvalue?.ai : undefined,
    benchmark:
      job.status === "completed" ? job.returnvalue?.benchmark : undefined,
  };
}

app.get("/api/audit/:jobId/stream", async (request: Request, response: Response) => {
  const rawJobId = request.params.jobId;
  if (typeof rawJobId !== "string") {
    response.status(400).json({ error: "jobId is required" });
    return;
  }
  const usesMemoryQueue = Boolean(getInMemoryAuditJob(rawJobId));
  const initialJob = usesMemoryQueue
    ? undefined
    : await auditQueue.getJob(rawJobId);
  if (!usesMemoryQueue && !initialJob) {
    response.status(404).json({ error: "job not found" });
    return;
  }

  response.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();

  let closed = false;
  const cleanup = () => {
    clearInterval(heartbeat);
    if (usesMemoryQueue) {
      inMemoryAuditEvents.off("waiting", onJobEvent);
      inMemoryAuditEvents.off("active", onJobEvent);
      inMemoryAuditEvents.off("progress", onJobEvent);
      inMemoryAuditEvents.off("completed", onJobEvent);
      inMemoryAuditEvents.off("failed", onJobEvent);
    } else {
      auditQueueEvents.off("waiting", onJobEvent);
      auditQueueEvents.off("active", onJobEvent);
      auditQueueEvents.off("progress", onJobEvent);
      auditQueueEvents.off("completed", onJobEvent);
      auditQueueEvents.off("failed", onJobEvent);
    }
  };
  const finish = () => {
    if (closed) return;
    closed = true;
    cleanup();
    response.end();
  };
  const sendSnapshot = async () => {
    if (closed) return;
    const memoryJob = getInMemoryAuditJob(rawJobId);
    if (memoryJob) {
      const snapshot = inMemoryAuditJobSnapshot(memoryJob);
      response.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      if (snapshot.status === "completed" || snapshot.status === "failed") finish();
      return;
    }
    const job = await auditQueue.getJob(rawJobId);
    if (closed) return;
    if (!job) {
      response.write(`data: ${JSON.stringify({ jobId: rawJobId, status: "failed", failedReason: "job not found" })}\n\n`);
      finish();
      return;
    }
    const snapshot = await auditJobSnapshot(job);
    if (closed) return;
    response.write(`data: ${JSON.stringify(snapshot)}\n\n`);
    if (snapshot.status === "completed" || snapshot.status === "failed") finish();
  };
  const onJobEvent = ({ jobId }: { jobId: string }) => {
    if (jobId !== rawJobId || closed) return;
    void sendSnapshot().catch((error: unknown) => {
      console.error("Failed to stream audit progress:", error);
      finish();
    });
  };
  const onClose = () => {
    closed = true;
    cleanup();
  };
  const heartbeat = setInterval(() => {
    if (!closed) response.write(": keep-alive\n\n");
  }, 15_000);

  if (usesMemoryQueue) {
    inMemoryAuditEvents.on("waiting", onJobEvent);
    inMemoryAuditEvents.on("active", onJobEvent);
    inMemoryAuditEvents.on("progress", onJobEvent);
    inMemoryAuditEvents.on("completed", onJobEvent);
    inMemoryAuditEvents.on("failed", onJobEvent);
  } else {
    auditQueueEvents.on("waiting", onJobEvent);
    auditQueueEvents.on("active", onJobEvent);
    auditQueueEvents.on("progress", onJobEvent);
    auditQueueEvents.on("completed", onJobEvent);
    auditQueueEvents.on("failed", onJobEvent);
  }
  response.on("close", onClose);
  response.write(": connected\n\n");
  try {
    await sendSnapshot();
  } catch (error) {
    console.error("Failed to initialize audit progress stream:", error);
    finish();
  }
});

function verifyGithubSignature(payload: Buffer, signature: string | undefined): boolean {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return true;
  if (!signature?.startsWith("sha256=")) return false;

  const digest = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex");
  return crypto.timingSafeEqual(
    Buffer.from(signature.slice(7)),
    Buffer.from(digest),
  );
}

app.post("/api/webhooks/github", async (request: Request, response: Response) => {
  const payload = request.body as Buffer;
  const event = request.header("x-github-event");
  const signature = request.header("x-hub-signature-256");

  if (!verifyGithubSignature(payload, signature)) {
    response.status(401).json({ error: "invalid GitHub signature" });
    return;
  }

  if (event === "ping") {
    response.json({ status: "pong" });
    return;
  }

  if (event !== "pull_request") {
    response.status(202).json({ status: "ignored", event });
    return;
  }

  const body = JSON.parse(payload.toString("utf8")) as {
    action?: string;
    pull_request?: { title?: string; head?: { sha?: string } };
  };
  const action = body.action ?? "unknown";
  const sha = body.pull_request?.head?.sha;

  if (action === "opened" || action === "synchronize" || action === "reopened") {
    response.status(202).json({
      status: "accepted",
      event,
      action,
      sha,
      message:
        "Webhook received. Configure GITHUB_WEBHOOK_SECRET and fetch changed files before queueing diffs.",
    });
    return;
  }

  response.status(202).json({ status: "ignored", event, action });
});

app.use(
  (
    error: unknown,
    _request: Request,
    response: Response,
    _next: express.NextFunction,
  ) => {
    console.error(error);
    response.status(500).json({
      error: error instanceof Error ? error.message : "internal server error",
    });
  },
);

const port = Number(process.env.PORT ?? "4000");
await refreshQueueMode();
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`PolyPulse API listening on http://0.0.0.0:${port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}; shutting down`);
  server.close();
  stopInMemoryQueue();
  await auditWorker.close();
  await auditQueueEvents.close();
  await auditQueue.close();
  await Promise.all([
    producerRedisConnection.quit(),
    workerRedisConnection.quit(),
    queueEventsRedisConnection.quit(),
  ]);
  await shutdownTelemetry();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
