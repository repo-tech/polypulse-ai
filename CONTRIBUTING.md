# Contributing to PolyPulse AI

Thanks for helping improve PolyPulse AI. Changes should be focused, tested, and safe for the repositories and credentials being audited.

## Development setup

Install the dependencies for the app you are changing, then build from the repository root:

```powershell
npm ci --prefix apps/api-gateway
npm ci --prefix apps/mcp-server
npm ci --prefix apps/web
npm run build:all
```

The Rust analyzer is built with the repository's Cargo wrapper, which uses WSL on Windows:

```powershell
npm run build:rust
npm run test:rust
npm test --prefix apps/api-gateway
```

Run the Rust unit tests and API tests for changes that affect their behavior. For wider changes, also run `npm run build:all`, `npm run fmt:rust`, and `npm run clippy:rust`.

## Adding or changing language rules

Language detection, source slicing, and static checks live in `apps/rust-analyzer/src/`. When adding a language:

1. Extend the language parser and file-extension mapping.
2. Add narrow checks that avoid reporting comments, unchanged diff context, or test-only code as production findings.
3. Keep findings deterministic and include an actionable rule identifier, severity, line, column, and message.
4. Update optimized-context handling only when the new language requires it.
5. Add Rust unit tests covering both a positive case and relevant false-positive or diff-context boundaries.
6. Update the supported-language documentation in `README.md` and `docs/architecture.md`.

Run `npm run test:rust` for Rust rule changes and `npm test --prefix apps/api-gateway` for API behavior, tokenization, queue, or child-process changes.

## Commit and pull request process

Use Conventional Commit subjects, for example:

- `feat: add a language rule`
- `fix: preserve line locations in sliced diffs`
- `docs: explain local MCP setup`
- `test: cover ignored test-file findings`

Keep pull requests focused. Include the motivation, notable behavior changes, and test commands/results. Link related issues, describe any security or privacy implications, and do not include real secrets, private source code, build output, or dependency directories.

Before submitting, check `git diff --check`, make sure `.env` files and generated artifacts are ignored, and confirm the relevant builds/tests pass.
