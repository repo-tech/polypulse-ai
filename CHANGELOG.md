# Changelog

## [1.0.0] - 2026-12-26

Initial public release of PolyPulse AI.

### Added

- Rust static analyzer for JavaScript, TypeScript, Rust, Python, Go, Java, C, C++, and C# with language/file mismatch checks.
- Unified-diff slicing that focuses static findings on added lines and produces compact LLM context while omitting test, fixture, snapshot, and lock-file noise.
- Express API with BullMQ producer/worker orchestration, separate Redis connections, retry policy, GitHub PR URL auditing, and SSE audit progress.
- `cl100k_base` token/cost benchmarking, deterministic-only LLM short-circuiting, a timeout-bounded Rust child process, and structured AI findings/auto-fix suggestions.
- Per-request OpenAI, Groq, OpenRouter, and Ollama BYOK configuration with credentials held only in gateway process memory and excluded from queue payloads.
- Next.js dark dashboard with nine-language samples, source upload, PR URL mode, live audit progress, token comparison, and AI provider settings.
- Local stdio MCP server with `polypulse_audit_local_diff` and `polypulse_scan_file` tools.
- Multi-stage production API/web Dockerfiles, Docker Compose deployment, Nginx reverse proxy, GitHub CI dogfooding, and semantic release automation.
- Reproducible token/latency benchmark runner and architecture documentation.

### Verification

- Rust tests: 17/17 passing.
- API tests: 10/10 passing.
- API, MCP server, and web production builds passed.
- Production Docker images and isolated runtime smoke tests passed, including SSE completion and BYOK queue-payload isolation.
