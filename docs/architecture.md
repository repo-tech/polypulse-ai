# PolyPulse AI architecture

PolyPulse AI is a polyglot audit pipeline built around a Rust static pre-filter. It accepts source snippets and GitHub pull-request diffs, queues audits in BullMQ, optionally requests a structured semantic review, and streams job progress to the web client.

## Components and data flow

```text
Next.js dashboard ── POST /api/audit or /api/audit/github-pr ──> Express API
       │                                                        │
       │ <── GET /api/audit/:jobId/stream (SSE) ────────────────┤
       │                                                        v
       └────────────────────────────────────────────────── Redis / BullMQ
                                                               │
                                                               v
                                                         Rust analyzer
                                                               │
                                              optimized context + findings
                                                               v
                                              optional structured LLM review
                                                               │
                                              OpenTelemetry traces to Jaeger

Local IDE ── MCP stdio server ── git diff / file ──> Rust analyzer
```

### Web dashboard

The Next.js App Router dashboard offers a code sandbox and GitHub PR URL mode, nine language selections, file upload, token/cost benchmarks, audit findings, and provider settings. It subscribes to `GET /api/audit/:jobId/stream` using `EventSource`; status polling is retained as a fallback.

### API gateway and queue

The Express gateway validates requests and returns a BullMQ job ID after enqueueing. Producer, worker, and QueueEvents each use dedicated Redis connections. Jobs use exponential backoff and bounded retries. Source inputs and fetched PR diffs are limited to 1 MB; PR diffs are limited to 100 supported files.

The API exposes:

- `POST /api/audit` for snippets or source code.
- `POST /api/audit/github-pr` for a GitHub PR URL (optional GitHub token for private/restricted access).
- `GET /api/audit/:jobId` for a status/result snapshot.
- `GET /api/audit/:jobId/stream` for server-sent progress snapshots.

The progress lifecycle is `queued` -> `rust-scan` -> `ai-review` -> `completed` (or `failed`). Nginx disables response buffering for `/api/` to support SSE.

### Rust static engine and context slicing

The Rust release binary reads one JSON input from standard input and writes a JSON report to standard output. A child-process timeout bounds gateway waits. GitHub diffs are split into per-file inputs by the gateway; the analyzer maps added lines to their file and line locations.

Rules are language-aware heuristics, not complete compiler or AST analysis. Findings cover common risky patterns such as hardcoded secrets, dynamic evaluation, serial awaits in loops, Rust panic/unsafe idioms, Python unsafe execution/deserialization, ignored Go errors and SQL formatting, SQL string concatenation, and unsafe C/C++ memory routines.

Optimized context removes diff metadata, deleted lines, unchanged lines, comments, blank lines, and boilerplate imports. It keeps new risky lines or, when no static finding exists, up to 20 concise production signatures. Test, fixture, snapshot, and lock-file context is excluded unless a critical secret is detected. Deterministic findings set `requiresLlm` to false, avoiding a semantic LLM request.

### Nine-language support

| Language | Common file extensions | Representative checks |
| --- | --- | --- |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` | Secrets, `eval`, `await` in loops, unused declarations |
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` | JavaScript checks plus `any` type use |
| Rust | `.rs` | Secrets, production `unwrap`/`expect`, `unsafe`, cloning in loops |
| Python | `.py` | Secrets, `eval`/`exec`, `pickle.loads`, bare `except`, `shell=True` |
| Go | `.go` | Secrets, ignored errors, SQL formatting, goroutine lifecycle hints |
| Java | `.java` | Secrets, SQL concatenation, empty catches, console output |
| C | `.c`, `.h` | Unsafe memory APIs and allocation leak heuristics |
| C++ | `.cc`, `.cpp`, `.cxx`, `.hpp`, `.hh` | Unsafe memory APIs and raw allocation heuristics |
| C# | `.cs` | Secrets, SQL concatenation, empty catches, console output |

The selected language is checked against the file extension and recognizable syntax. Static findings are heuristic signals for review, not proof of exploitability.

## Token benchmark and measured latency

The API uses `js-tiktoken` with `cl100k_base`. `standardToolTokens` counts the full raw source/diff plus a verbose review prompt. `polypulseTokens` counts the optimized context and compact structured-review prompt, and is zero when the static report does not require an LLM. The tiny-snippet guard ensures the PolyPulse count does not exceed the standard baseline.

The following results were measured with the compiled Rust release analyzer on the Windows/WSL2 development host. The Node benchmark ran each case three times and reports medians. The PR fixture contains five files and 500 added TypeScript source lines.

| Scenario | Standard tokens | PolyPulse tokens | Saved | Reduction | Rust-reported latency | Median Windows-to-WSL host wall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 500-line, five-file PR diff | 3,947 | 604 | 3,343 | 84.7% | 73.760 ms summed across five files | 1,439.831 ms |
| Hardcoded-secret snippet | 67 | 0 | 67 | 100.0% | 16.488 ms | 279.583 ms |
| Clean tiny snippet | 65 | 64 | 1 | 1.5% | 20.587 ms | 455.248 ms |

Host wall time includes sequential WSL process launches and is not the Rust scan duration or queue-enqueue latency. Rust-reported multi-file time is the sum across its five per-file analyzer reports. Results are fixture- and host-specific; the measurement script is [scripts/benchmark-release.mjs](../scripts/benchmark-release.mjs).

## GitHub PR URL auditing

The client submits `prUrl` to `POST /api/audit/github-pr`. The gateway accepts only GitHub PR URL paths, fetches the corresponding `.diff`, optionally authenticates with the supplied GitHub token, rejects empty/oversized responses, maps supported source files to languages, then enqueues them through the same Rust and AI pipeline as manual audits. GitHub credentials are only used for fetching the diff and are not stored in BullMQ job data.

## SSE progress streaming

`GET /api/audit/:jobId/stream` uses `text/event-stream`, emits an initial snapshot and subsequent queue/progress snapshots, and closes after completion/failure. Fifteen-second keepalives keep intermediaries from idling out the connection. Nginx sets `proxy_buffering off` on API routes. The dashboard switches to status polling if EventSource is unavailable or errors.

## BYOK privacy architecture

The dashboard stores user-selected provider, model, and key in browser `localStorage`; this storage is not encrypted. It submits those values with each audit request. The API validates the provider/model and keeps the API key in a process-local map keyed by job ID. Only source inputs are serialized as BullMQ data; the user-provided key is not placed in Redis and is deleted from the map when processing completes or permanently fails.

The ephemeral in-memory handoff requires producer and worker to run in the same gateway process. It is not suitable for horizontally separated producer and worker services without a different secure credential handoff. Server-managed OpenAI credentials may instead be configured with `OPENAI_API_KEY`. Use HTTPS, secure browsers, and organizational secret-management policies for production.

Supported providers and default models:

| Provider | Model | API base URL |
| --- | --- | --- |
| OpenAI | `gpt-4o-mini` | OpenAI default |
| Groq | `llama-3.3-70b-versatile` | `https://api.groq.com/openai/v1` |
| OpenRouter | `meta-llama/llama-3.3-70b-instruct:free` | `https://openrouter.ai/api/v1` |
| Ollama | `qwen2.5-coder:7b` | `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`) |

When a key is configured and semantic review is required, the gateway uses structured generation for severity, finding title/detail, source location, and a suggested replacement. Deterministic-only audits do not make an LLM request.

## Local IDE MCP server

`apps/mcp-server` is a standalone TypeScript stdio MCP server. It exposes:

- `polypulse_audit_local_diff` — scans supported files in `git diff HEAD` from the configured repository.
- `polypulse_scan_file` — scans a repository-local source file.

Build it with `npm run build --prefix apps/mcp-server`. Configure an IDE MCP server with `node` and `apps/mcp-server/dist/index.js`, then set `POLYPULSE_REPO_ROOT` and `RUST_ANALYZER_PATH`. The Windows server checks for a native `.exe` and supports WSL fallback; Linux uses the native release binary.

Example Cursor/Claude configuration:

```json
{
  "mcpServers": {
    "polypulse-ai": {
      "command": "node",
      "args": ["C:/path/to/polypulse-ai/apps/mcp-server/dist/index.js"],
      "env": {
        "POLYPULSE_REPO_ROOT": "C:/path/to/polypulse-ai",
        "RUST_ANALYZER_PATH": "C:/path/to/polypulse-ai/apps/rust-analyzer/target/release/rust-analyzer.exe"
      }
    }
  }
}
```

## Production deployment and operations

The production Compose stack builds multi-stage API and Next.js images, compiles the Rust analyzer into the API image, and routes traffic through Nginx. Redis and PostgreSQL are internal services; Jaeger UI is loopback-bound. For AWS EC2, terminate public TLS at an ALB and restrict the EC2 ingress rule to that ALB.

```bash
cp .env.production.example .env
# Set distinct REDIS_PASSWORD and POSTGRES_PASSWORD values.
docker compose --env-file .env -f docker-compose.prod.yml config
docker compose --env-file .env -f docker-compose.prod.yml up --build -d
docker compose --env-file .env -f docker-compose.prod.yml ps
```

PostgreSQL/pgvector is provisioned for the deployment but the current API does not persist audits there. The all-in-one Jaeger service uses ephemeral trace storage; production deployments needing durable trace history should configure an appropriate backend.

## Verification

The v1.0.0 release verification recorded 17/17 Rust tests and 10/10 API tests passing, successful API/MCP/web builds, production Docker image builds, SSE completion, and a check that a BYOK sentinel was absent from the BullMQ job payload.

Run the local checks:

```powershell
npm run fmt:rust
npm run clippy:rust
npm run test:rust
npm test --prefix apps/api-gateway
npm run build:all
```
