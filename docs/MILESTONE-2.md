# Milestone 2

## Install and build

From Windows PowerShell:

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai
Copy-Item apps\api-gateway\.env.example apps\api-gateway\.env
wsl docker compose up -d
Set-Location apps\api-gateway
npm install
npm run build
```

Because this environment has another listener on Redis port `6379`, set this in `apps/api-gateway/.env`:

```dotenv
REDIS_HOST=127.0.0.1
REDIS_PORT=6380
OPENAI_API_KEY=
```

`OPENAI_API_KEY` left blank enables the built-in mock AI review. Docker Compose publishes container Redis `6379` as Windows Redis `6380`.

## Run

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai\apps\api-gateway
npm start
```

The Express server and BullMQ worker both start on `http://127.0.0.1:4000`.

## Test mock pipeline

```powershell
$body = @{
  code = 'const API_KEY = "sk-demo-key-12345678";`nfor (const x of xs) { for (const y of ys) { eval(y); } }'
  language = "javascript"
  fileName = "sample.js"
} | ConvertTo-Json

$result = Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:4000/api/audit" `
  -ContentType "application/json" -Body $body

$result.jobId
Invoke-RestMethod "http://127.0.0.1:4000/api/audit/$($result.jobId)"
```

The dashboard uses `GET /api/audit/:jobId/stream` (Server-Sent Events) for live
`queued` → `rust-scan` → `ai-review` → `completed` progress. The GET job endpoint
remains available as a polling fallback.

```powershell
Invoke-RestMethod "http://127.0.0.1:4000/health"
Invoke-RestMethod "http://127.0.0.1:4000/api/webhooks/github" `
  -Method Post -ContentType "application/json" -Body '{"zen":"test"}'
```

## Redis connectivity troubleshooting

If `/health` reports `"status":"degraded"` or audit requests return `503`, the Windows Node process cannot connect to the configured Redis endpoint. Confirm Redis inside WSL and the forwarded Windows port:

```powershell
wsl docker exec polypulse-ai-redis-1 redis-cli ping
Test-NetConnection 127.0.0.1 -Port 6380
```

If Redis answers `PONG` inside Docker but Windows cannot reach it, restart WSL networking (this stops all running WSL distributions and containers), then bring the stack back up:

```powershell
wsl --shutdown
wsl docker compose up -d
```

Wait for Redis to become healthy, stop and restart the API process so it reconnects, then check `http://localhost:4000/health` again. Its `redis.ready` field must be `true` before submitting audits.

## OpenAI mode

Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL=gpt-4o-mini`, then restart `npm start`.
The web dashboard also has **AI Provider** settings for OpenAI, Groq, OpenRouter, and
Ollama. BYOK credentials are saved in browser localStorage and are kept only in the API
process memory for the duration of the queued job; they are not copied into BullMQ data.
Keep the API and its worker in the same process when using BYOK. LocalStorage is not
encrypted, so do not save a key in a shared browser. Ollama must be reachable from the API
host; override `OLLAMA_BASE_URL` if it is not at `http://127.0.0.1:11434/v1`.

## GitHub PR diff audits and token benchmarks

The API fetches a pull request's `.diff` from GitHub and queues it through the same Rust/AI worker. Public pull requests do not need a token; private repositories require a GitHub token:

```powershell
$body = @{
  prUrl = "https://github.com/owner/repository/pull/123"
  githubToken = "ghp_your_read_only_token"
} | ConvertTo-Json
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:4000/api/audit/github-pr" `
  -ContentType "application/json" -Body $body
```

Completed jobs return a `benchmark` object with real `cl100k_base` token counts, reduction percentage, and estimated savings at $5 per million tokens. Do not save personal GitHub tokens in source-controlled files.
The Rust context slicer analyzes added diff lines, omits test/fixture/snapshot/lock-file
context except for critical secrets, and sends a maximum of 20 concise signatures when no
medium-or-higher static issue is present.

## Telemetry

Traces are exported to Jaeger through OTLP HTTP at `http://127.0.0.1:4318/v1/traces`. Open `http://localhost:16686` and select service `polypulse-api-gateway`. Custom spans are named `rust_scan_duration` and `llm_review_duration`.
