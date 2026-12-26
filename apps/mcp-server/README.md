# PolyPulse local IDE MCP server

Build from the monorepo root:

```powershell
npm install --prefix apps\mcp-server
npm run build --prefix apps\mcp-server
```

Build the Rust release binary first:

```powershell
npm run build:rust
```

Configure Cursor, Claude Code, or another stdio MCP client from the monorepo root:

```json
{
  "mcpServers": {
    "polypulse": {
      "command": "node",
      "args": ["apps/mcp-server/dist/index.js"]
    }
  }
}
```

Tools:

- `polypulse_audit_local_diff`: scans each supported changed source-file diff from `git diff HEAD`.
- `polypulse_scan_file`: scans a supported source file inside the configured repository.

The server finds the nearest monorepo root containing `apps/rust-analyzer/Cargo.toml`. Set `POLYPULSE_REPO_ROOT` when the IDE starts in a different directory. On Windows it invokes the WSL release binary with `wsl --exec`; on Linux it runs the native release binary. `RUST_ANALYZER_PATH` overrides the default and can be relative to the repository root or an absolute platform path. Windows also accepts a WSL path such as `/mnt/c/...`.
