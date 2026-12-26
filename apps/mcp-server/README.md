# PolyPulse MCP

Connect PolyPulse to supported AI coding clients with one command. The
installer presents client choices and safely merges the selected entries into
existing MCP configuration files:

```powershell
npx -y polypulse-mcp install
```

Use `--all` to configure every supported client without a prompt, or
`--client=vscode,cursor` to choose specific clients non-interactively.
Supported clients: GitHub Copilot CLI, VS Code, Cursor, Claude Code, Claude
Desktop, Windsurf, and Gemini CLI. The installer supports Windows and Linux,
uses the bundled platform analyzer, and requires no repository clone or local
Rust installation. Restart selected clients after setup.

The server provides `polypulse_audit_local_diff` for uncommitted changes and
`polypulse_scan_file` for a supported source file in the current working
directory. Running `npx -y polypulse-mcp` directly starts the stdio server;
use the `install` subcommand to register it with AI clients.

## From Source

From the monorepo root, build the analyzer and MCP server:

```powershell
npm run build:rust
npm run build --prefix apps/mcp-server
```

Configure the MCP client to run `apps/mcp-server/dist/index.js`.
`RUST_ANALYZER_PATH` can override the bundled binary when developing locally.
