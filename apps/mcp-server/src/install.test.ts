import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClientTargets, writeClientConfig } from "./install.js";

test("offers workspace and global config targets for supported clients", () => {
  const root = path.resolve("sample-project");
  const home = path.resolve("sample-home");
  const targets = createClientTargets(root, home);

  assert.deepEqual(
    targets.map((target) => target.id),
    [
      "copilot-cli",
      "vscode",
      "cursor",
      "claude-code",
      "claude-desktop",
      "windsurf",
      "gemini-cli",
    ],
  );
  assert.deepEqual(targets[0]?.serverConfig, {
    type: "local",
    command: "npx",
    args: ["-y", "polypulse-mcp"],
    tools: ["*"],
  });
  assert.deepEqual(targets[1]?.serverConfig, {
    type: "stdio",
    command: "npx",
    args: ["-y", "polypulse-mcp"],
    env: { POLYPULSE_REPO_ROOT: root },
  });
});

test("adds PolyPulse to JSONC config without removing other MCP servers", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "polypulse-mcp-install-"));
  try {
    const configPath = path.join(tempRoot, "mcp.json");
    const contents = `{
  // Keep this existing server.
  "mcpServers": {
    "existing": { "command": "other-mcp" }
  }
}\n`;
    await writeFile(configPath, contents, "utf8");

    await writeClientConfig({
      id: "cursor",
      label: "Cursor",
      configPath,
      propertyPath: ["mcpServers", "polypulse-ai"],
      serverConfig: {
        command: "npx",
        args: ["-y", "polypulse-mcp"],
      },
    });

    const updated = await readFile(configPath, "utf8");
    assert.match(updated, /Keep this existing server/);
    assert.match(updated, /"existing"/);
    assert.match(updated, /"polypulse-ai"/);
    assert.match(updated, /"polypulse-mcp"/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("fails safely when an existing MCP config is malformed", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "polypulse-mcp-install-"));
  try {
    const configPath = path.join(tempRoot, "mcp.json");
    await writeFile(configPath, `{"mcpServers":`, "utf8");

    await assert.rejects(
      writeClientConfig({
        id: "cursor",
        label: "Cursor",
        configPath,
        propertyPath: ["mcpServers", "polypulse-ai"],
        serverConfig: {
          command: "npx",
          args: ["-y", "polypulse-mcp"],
        },
      }),
      /Cannot safely update/,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
