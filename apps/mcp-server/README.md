# PolyPulse MCP

Add this configuration to Cursor, Claude Code, or Windsurf. `npx` downloads the
server and bundled analyzer on first run; no repository clone or Rust
installation is required.

```json
{
  "mcpServers": {
    "polypulse-ai": {
      "command": "npx",
      "args": ["-y", "polypulse-mcp"]
    }
  }
}
```

The server provides `polypulse_audit_local_diff` for uncommitted changes and
`polypulse_scan_file` for a supported source file in the current working
directory. Set `POLYPULSE_REPO_ROOT` to scan a different repository.

## From Source

From the monorepo root, build the analyzer and MCP server:

```powershell
npm run build:rust
npm run build --prefix apps/mcp-server
```

Configure the MCP client to run
`apps/mcp-server/dist/index.js`. `RUST_ANALYZER_PATH` can override the bundled
platform binary when developing locally.
