# [1.1.0](https://github.com/repo-tech/polypulse-ai/compare/v1.0.2...v1.1.0) (2026-12-26)


### Bug Fixes

* **review:** generate concrete code auto-fixes ([6dce77a](https://github.com/repo-tech/polypulse-ai/commit/6dce77aaf430e716009bc89ab1702927e6e4c718))


### Features

* **mcp-server:** add one-command multi-client setup ([9e5b561](https://github.com/repo-tech/polypulse-ai/commit/9e5b56155628d4754c69ee09d5e29d4670f4af52))

## [1.0.2](https://github.com/repo-tech/polypulse-ai/compare/v1.0.1...v1.0.2) (2026-12-26)


### Bug Fixes

* **api-gateway:** add Redis outage fallback and complete results ([8f73bba](https://github.com/repo-tech/polypulse-ai/commit/8f73bba91c7a4e0e581b216d870c4aae6d4c6381))
* **mcp-server:** package bundled analyzers for npx ([40f9119](https://github.com/repo-tech/polypulse-ai/commit/40f9119c39fdd66957a7dd39a0a42d82eb64e2d7))
* **release:** bundle analyzer binaries for MCP publishing ([1ee788b](https://github.com/repo-tech/polypulse-ai/commit/1ee788b0cb70a387b9d637a13817babcd83928bf))
* **web:** hydrate completed SSE results and use npx MCP config ([5f42b12](https://github.com/repo-tech/polypulse-ai/commit/5f42b12c27b12a58f5275970cf15c9ff240e8936))

# Changelog

## [1.0.1] - 2026-12-26

### Security

- Ran non-forced `npm audit fix` across the root and app workspaces. The remaining high/critical advisories require major upgrades (including semantic-release 25, AI SDK 7, Zod 4, and Next.js 16), so those upgrades are deferred to avoid breaking the 1.x dependency lines.
- At release preparation, npm reported root 1 critical/19 high, API 11 high, MCP 1 high, and web 1 high advisories. These are disclosed, not represented as fixed by this release.

### Documentation

- Add contributor guidance, a security policy, and a project code of conduct.
- Add the README Mermaid architecture overview and dashboard preview placeholder.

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
