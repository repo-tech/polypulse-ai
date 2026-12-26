# PolyPulse AI

![Rust tests: 17/17 passing](https://img.shields.io/badge/Rust_Tests-17%2F17_Passing-brightgreen)
![API tests: 10/10 passing](https://img.shields.io/badge/API_Tests-10%2F10_Passing-brightgreen)
![Release: v1.0.2](https://img.shields.io/badge/Release-v1.0.2-blue)

PolyPulse AI is a polyglot code-audit platform that combines a fast Rust static pre-filter, BullMQ job orchestration, optional structured LLM review, and a local IDE MCP server. The monorepo includes a Next.js dashboard, Express API gateway, Redis queue, OpenTelemetry export, and production Docker Compose/Nginx setup.

[Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## Architecture at a glance

```mermaid
flowchart LR
    Web["Web dashboard"] --> API["Express API + BullMQ"]
    MCP["Local IDE / MCP"] --> Rust["Rust static pre-filter"]
    API --> Rust
    Rust --> Bench["js-tiktoken benchmark"]
    Bench -->|LLM review when required| LLM["Structured LLM"]
    LLM --> Result["Findings and suggested fixes"]
    Bench --> Result
    API -. OpenTelemetry spans .-> Jaeger["Jaeger"]
    Rust -. scan duration .-> Jaeger
    LLM -. review duration .-> Jaeger
    Result -->|SSE progress/results| Web
```

## Dashboard & telemetry preview

![PolyPulse AI Dashboard](docs/assets/dashboard-preview.png)

Preview placeholder: add a dashboard screenshot at `docs/assets/dashboard-preview.png` (or replace the image link with a short GIF) when a release capture is available.

## Highlights

- Static checks and changed-line context slicing for JavaScript, TypeScript, Rust, Python, Go, Java, C, C++, and C#.
- GitHub pull request `.diff` auditing and source-code sandbox audits.
- SSE progress events (`queued`, `rust-scan`, `ai-review`, `completed`) with a browser polling fallback.
- Real `cl100k_base` token benchmarks and deterministic-only short-circuiting.
- Optional OpenAI, Groq, OpenRouter, and Ollama reviews with structured findings and suggested fixes.
- Local Cursor, Windsurf, and Claude Code integration through the Model Context Protocol.
- Docker Compose services for Redis, PostgreSQL/pgvector, Jaeger, the API, web dashboard, and Nginx.

## Token and latency benchmark

Measured locally using the compiled Rust release analyzer and `js-tiktoken` (`cl100k_base`). Each case was run three times; latency values below are medians. The multi-file case has five TypeScript files and exactly 500 added source lines. The standard baseline tokenizes the complete input plus the verbose review prompt; PolyPulse tokenizes the optimized context and compact prompt, or zero tokens when static findings short-circuit the LLM.

| Scenario | Standard AI tokens | PolyPulse tokens | Tokens saved | Reduction | Rust-reported latency | Host wall latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 500-line, five-file PR diff | 3,947 | 604 | 3,343 | 84.7% | 73.760 ms total across five files | 1,439.831 ms |
| Hardcoded-secret snippet | 67 | 0 | 67 | 100.0% | 16.488 ms | 279.583 ms |
| Clean tiny snippet | 65 | 64 | 1 | 1.5% | 20.587 ms | 455.248 ms |

Host wall time measures sequential Windows-to-WSL analyzer launches and includes process/WSL startup; it is not the queue-enqueue latency. Rust-reported time is the analyzer's own elapsed duration (summed across the five files for the PR case). These are local fixture measurements, not a general performance guarantee.

Reproduce the benchmark from the repository root:

```powershell
npm ci --prefix apps/api-gateway
npm run build:rust
node scripts\benchmark-release.mjs
```

On Linux, build the Rust binary with Cargo before running the same Node script. The runner uses a native Windows `.exe` when available and otherwise invokes the Windows-hosted WSL release binary.

## Supported languages

| Language | Common extensions | Representative static checks |
| --- | --- | --- |
| ![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black) | `.js`, `.jsx`, `.mjs`, `.cjs` | Hardcoded secrets, `eval`, `await` in loops, unused declarations |
| ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white) | `.ts`, `.tsx`, `.mts`, `.cts` | JavaScript checks plus `any` usage |
| ![Rust](https://img.shields.io/badge/Rust-000000?style=flat&logo=rust&logoColor=white) | `.rs` | Hardcoded secrets, production `unwrap`/`expect`, `unsafe`, cloning in loops |
| ![Python](https://img.shields.io/badge/Python-3776AB?style=flat&logo=python&logoColor=white) | `.py` | Hardcoded secrets, `eval`/`exec`, unsafe pickle, bare `except`, `shell=True` |
| ![Go](https://img.shields.io/badge/Go-00ADD8?style=flat&logo=go&logoColor=white) | `.go` | Hardcoded secrets, ignored error assignment, SQL formatting, goroutine lifecycle hints |
| ![Java](https://img.shields.io/badge/Java-ED8B00?style=flat&logo=openjdk&logoColor=white) | `.java` | Hardcoded secrets, SQL concatenation, empty catch blocks, production console output |
| ![C](https://img.shields.io/badge/C-A8B9CC?style=flat&logo=c&logoColor=white) | `.c`, `.h` | Unsafe memory APIs, allocation leak heuristics |
| ![C++](https://img.shields.io/badge/C%2B%2B-00599C?style=flat&logo=cplusplus&logoColor=white) | `.cc`, `.cpp`, `.cxx`, `.hpp`, `.hh` | Unsafe memory APIs, raw allocation heuristics |
| ![C#](https://img.shields.io/badge/C%23-512BD4?style=flat&logo=csharp&logoColor=white) | `.cs` | Hardcoded secrets, SQL concatenation, empty catch blocks, production console output |

The analyzer uses language-aware source slicing and heuristic static rules; it is not a full compiler or type checker. Unified diffs are scanned on added lines, and test/fixture/snapshot/lock-file context is excluded from optimized LLM context unless a critical secret is found. For a clean change, only concise signatures are retained.

## Quick start

### Requirements

- Node.js 20 or later and stable Rust/Cargo.
- Redis for a durable, distributed BullMQ queue (optional; the API falls back to an in-memory queue when Redis is unavailable).
- Docker Engine and Docker Compose v2 for the full infrastructure stack.

### Start infrastructure

```powershell
wsl docker compose up -d
```

On a Windows host using the Docker Engine inside WSL2, the Compose services bind to all interfaces. Check Redis from PowerShell with `Test-NetConnection 127.0.0.1 -Port 6379` and open Jaeger at `http://localhost:16686`. If localhost forwarding is unavailable, get the WSL address with `wsl hostname -I`.

### Build and run

```powershell
npm ci --prefix apps/api-gateway
npm ci --prefix apps/web
npm ci --prefix apps/mcp-server
npm run build:rust
npm run build:all
npm run test:rust
npm test --prefix apps/api-gateway
```

Copy `apps/api-gateway/.env.example` to `.env` in that app directory and set Redis connection values as needed. Start the API (`npm run dev --prefix apps/api-gateway`) and dashboard (`npm run dev --prefix apps/web`). The dashboard is served at `http://localhost:3000`.

The API checks Redis on startup and before enqueueing. `/health` reports `queueMode` as `redis-bullmq` or `in-memory-fallback`. In-memory mode keeps audits working without Redis, but its jobs are process-local and are not durable or shared across API instances.

Configure `OPENAI_API_KEY` on the gateway for server-side live reviews, or use the dashboard's **AI Provider** settings for per-user BYOK. Without a provider key, semantic reviews use mock mode; deterministic-only findings do not call an LLM.

## Audit inputs and progress

- `POST /api/audit` accepts a source snippet with language and file name.
- `POST /api/audit/github-pr` accepts a public or token-authorized GitHub pull request URL and fetches its `.diff`.
- `GET /api/audit/:jobId` returns a status snapshot.
- `GET /api/audit/:jobId/stream` sends progress snapshots as SSE events.
- `GET /health` reports the active queue mode and Redis connection status.

The web dashboard uses `EventSource` and falls back to status requests when streaming is unavailable. Request and diff input is limited to 1 MB; GitHub PR audits are capped at 100 supported source files.

## BYOK privacy

Provider credentials configured in the browser are stored in that browser's `localStorage` (which is not encrypted) and sent with the audit request. The gateway keeps the key in process memory keyed by the job ID; it is not placed in BullMQ job data or Redis. This design requires the producer and worker to run in the same API process and does not support a distributed producer/worker split for BYOK. Use HTTPS, avoid shared browser profiles, and prefer a server-side secret manager for centrally managed credentials. The server can use `OPENAI_API_KEY` when a request does not provide a key.

## Local IDE MCP server

Connect PolyPulse to supported AI coding clients with one command. The
installer presents client choices and safely merges the selected entries into
existing MCP configuration files:

```powershell
npx -y polypulse-mcp install
```

Use `npx -y polypulse-mcp install --all` to configure every supported client,
or `npx -y polypulse-mcp install --client=vscode,cursor` to choose clients
without a prompt. Supported clients: GitHub Copilot CLI, VS Code, Cursor,
Claude Code, Claude Desktop, Windsurf, and Gemini CLI. Windows and Linux use
the bundled analyzer binaries; no local Rust installation or manual JSON
editing is required. Restart selected clients after setup.

The server exposes `polypulse_audit_local_diff` for `git diff HEAD` and
`polypulse_scan_file` for a supported file in the current working directory.
Running `npx -y polypulse-mcp` directly starts the stdio server; use the
`install` subcommand to register it with an AI client.

### From Source

For monorepo development, build Rust and the MCP server with `npm run build:rust` and `npm run build --prefix apps/mcp-server`, then use this optional configuration:

```json
{
  "mcpServers": {
    "polypulse-ai": {
      "command": "node",
      "args": ["apps/mcp-server/dist/index.js"],
      "env": {
        "POLYPULSE_REPO_ROOT": "C:/path/to/polypulse-ai",
        "RUST_ANALYZER_PATH": "C:/path/to/polypulse-ai/apps/rust-analyzer/target/release/rust-analyzer.exe"
      }
    }
  }
}
```

## Production deployment

The production Compose file builds multi-stage API and web images and places Nginx in front of them. The API image includes the Linux Rust analyzer. Use an ALB with TLS for public AWS EC2 deployments; keep Redis and PostgreSQL unexposed and Jaeger bound to loopback. See [docs/architecture.md](docs/architecture.md) and [.env.production.example](.env.production.example).

## Release and verification

Versioned package manifests are set to `1.0.2`. CI runs Rust formatting, Clippy, tests, release build, changed-file dogfooding, and API/MCP/web builds. The release workflow builds Linux and Windows Rust binaries and publishes Conventional Commit releases.

```powershell
npm run fmt:rust
npm run clippy:rust
npm run test:rust
npm test --prefix apps/api-gateway
npm run build:all
```

## License

MIT. See [LICENSE](LICENSE).
