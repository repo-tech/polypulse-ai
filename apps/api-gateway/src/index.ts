import "dotenv/config";
import crypto from "node:crypto";
import express, { type Request, type Response } from "express";
import cors from "cors";
import {
  AUDIT_QUEUE_NAME,
  auditQueue,
  auditWorker,
  producerRedisConnection,
  workerRedisConnection,
  type AuditInput,
} from "./queue/auditQueue.js";
import { startTelemetry, shutdownTelemetry } from "./telemetry.js";

await startTelemetry();

const app = express();
const AUDIT_ENQUEUE_TIMEOUT_MS = 2_000;

class AuditEnqueueTimeoutError extends Error {
  constructor() {
    super(`Audit enqueue timed out after ${AUDIT_ENQUEUE_TIMEOUT_MS} ms`);
    this.name = "AuditEnqueueTimeoutError";
  }
}
app.use(cors({ origin: ["http://localhost:3000"] }));
app.use("/api/webhooks/github", express.raw({ type: "application/json", limit: "2mb" }));
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_request, response) => {
  const redisReady = producerRedisConnection.status === "ready";
  response.json({
    status: redisReady ? "ok" : "degraded",
    queue: AUDIT_QUEUE_NAME,
    redis: {
      host: process.env.REDIS_HOST ?? "127.0.0.1",
      port: Number(process.env.REDIS_PORT ?? "6379"),
      status: producerRedisConnection.status,
      ready: redisReady,
    },
  });
});

app.post("/api/audit", async (request: Request, response: Response) => {
  const body = request.body as Partial<AuditInput>;
  if (typeof body.code !== "string" || body.code.length === 0) {
    response.status(400).json({ error: "code is required" });
    return;
  }

  if (body.code.length > 1_000_000) {
    response.status(413).json({ error: "code exceeds 1 MB limit" });
    return;
  }

  if (producerRedisConnection.status !== "ready") {
    response.status(503).json({
      error: `Redis is ${producerRedisConnection.status}; cannot enqueue an audit job`,
      redis: {
        host: process.env.REDIS_HOST ?? "127.0.0.1",
        port: Number(process.env.REDIS_PORT ?? "6379"),
      },
    });
    return;
  }

  const input: AuditInput = {
    code: body.code,
    language: typeof body.language === "string" ? body.language : "text",
    fileName: typeof body.fileName === "string" ? body.fileName : "untitled.txt",
    source: "manual",
  };

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const job = await Promise.race([
      auditQueue.add("audit", input),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new AuditEnqueueTimeoutError()),
          AUDIT_ENQUEUE_TIMEOUT_MS,
        );
      }),
    ]);
    response.status(202).json({ jobId: job.id });
  } catch (error) {
    if (error instanceof AuditEnqueueTimeoutError) {
      response.status(504).json({ error: "Audit queue did not respond within 2 seconds" });
      return;
    }
    console.error("Failed to enqueue audit job:", error);
    response.status(503).json({ error: "Audit queue is unavailable" });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
});

app.get("/api/audit/:jobId", async (request: Request, response: Response) => {
  const rawJobId = request.params.jobId;
  if (typeof rawJobId !== "string") {
    response.status(400).json({ error: "jobId is required" });
    return;
  }
  const job = await auditQueue.getJob(rawJobId);
  if (!job) {
    response.status(404).json({ error: "job not found" });
    return;
  }

  const state = await job.getState();
  const status =
    state === "delayed" || state === "waiting" || state === "waiting-children"
      ? "waiting"
      : state;

  response.json({
    jobId: job.id,
    status,
    progress: job.progress,
    attemptsMade: job.attemptsMade,
    failedReason: job.failedReason,
    rust: status === "completed" ? job.returnvalue?.rust : undefined,
    ai: status === "completed" ? job.returnvalue?.ai : undefined,
  });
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
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`PolyPulse API listening on http://0.0.0.0:${port}`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}; shutting down`);
  server.close();
  await auditWorker.close();
  await auditQueue.close();
  await Promise.all([
    producerRedisConnection.quit(),
    workerRedisConnection.quit(),
  ]);
  await shutdownTelemetry();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
