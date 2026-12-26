import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { applyEdits, modify, parse, printParseErrorCode } from "jsonc-parser";

export type ClientId =
  | "copilot-cli"
  | "vscode"
  | "cursor"
  | "claude-code"
  | "claude-desktop"
  | "windsurf"
  | "gemini-cli";

export interface ClientTarget {
  id: ClientId;
  label: string;
  configPath: string;
  propertyPath: string[];
  serverConfig: Record<string, unknown>;
}

const SERVER_NAME = "polypulse-ai";
const USER_HOME = os.homedir();

function localServerConfig(workspaceRoot?: string): Record<string, unknown> {
  return {
    command: "npx",
    args: ["-y", "polypulse-mcp"],
    ...(workspaceRoot ? { env: { POLYPULSE_REPO_ROOT: workspaceRoot } } : {}),
  };
}

export function createClientTargets(
  workspaceRoot: string,
  home = USER_HOME,
): ClientTarget[] {
  const shared = localServerConfig();
  const workspace = localServerConfig(workspaceRoot);
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const vscodeUser =
    process.platform === "win32"
      ? path.join(appData, "Code", "User")
      : process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Code", "User")
        : path.join(home, ".config", "Code", "User");
  const claudeDesktop =
    process.platform === "win32"
      ? path.join(appData, "Claude", "claude_desktop_config.json")
      : process.platform === "darwin"
        ? path.join(
            home,
            "Library",
            "Application Support",
            "Claude",
            "claude_desktop_config.json",
          )
        : path.join(home, ".config", "Claude", "claude_desktop_config.json");

  return [
    {
      id: "copilot-cli",
      label: "GitHub Copilot CLI",
      configPath: path.join(home, ".copilot", "mcp-config.json"),
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: {
        type: "local",
        ...shared,
        tools: ["*"],
      },
    },
    {
      id: "vscode",
      label: "VS Code / GitHub Copilot",
      configPath: path.join(workspaceRoot, ".vscode", "mcp.json"),
      propertyPath: ["servers", SERVER_NAME],
      serverConfig: {
        type: "stdio",
        ...workspace,
      },
    },
    {
      id: "cursor",
      label: "Cursor (workspace)",
      configPath: path.join(workspaceRoot, ".cursor", "mcp.json"),
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: workspace,
    },
    {
      id: "claude-code",
      label: "Claude Code (workspace)",
      configPath: path.join(workspaceRoot, ".mcp.json"),
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: workspace,
    },
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      configPath: claudeDesktop,
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: shared,
    },
    {
      id: "windsurf",
      label: "Windsurf",
      configPath: path.join(home, ".codeium", "windsurf", "mcp_config.json"),
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: shared,
    },
    {
      id: "gemini-cli",
      label: "Gemini CLI",
      configPath: path.join(home, ".gemini", "settings.json"),
      propertyPath: ["mcpServers", SERVER_NAME],
      serverConfig: shared,
    },
  ];
}

export async function writeClientConfig(target: ClientTarget): Promise<void> {
  let contents = "{}\n";
  try {
    contents = await readFile(target.configPath, "utf8");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }

  const parseErrors: Array<{ error: number; offset: number; length: number }> = [];
  const parsed = parse(contents, parseErrors) as unknown;
  if (parseErrors.length > 0) {
    const firstError = parseErrors[0]!;
    throw new Error(
      `Cannot safely update ${target.configPath}: ${printParseErrorCode(firstError.error)} at offset ${firstError.offset}. Fix the existing JSON/JSONC syntax and retry.`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object in ${target.configPath}.`);
  }

  const edits = modify(contents, target.propertyPath, target.serverConfig, {
    formattingOptions: { insertSpaces: true, tabSize: 2 },
  });
  const updated = applyEdits(contents, edits);
  await mkdir(path.dirname(target.configPath), { recursive: true });
  await writeFile(target.configPath, updated, "utf8");
}

function parseClientSelection(
  answer: string,
  targets: ClientTarget[],
): ClientTarget[] {
  const values = answer
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (values.some((value) => value === "all" || value === "a")) return targets;

  const selected = new Set<ClientTarget>();
  for (const value of values) {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 1 || index > targets.length) {
      throw new Error(`Unknown selection "${value}". Enter client numbers or "all".`);
    }
    selected.add(targets[index - 1]!);
  }
  if (selected.size === 0) {
    throw new Error("Select at least one AI client to configure.");
  }
  return [...selected];
}

export async function installMcp(args: string[]): Promise<void> {
  if (process.platform !== "win32" && process.platform !== "linux") {
    throw new Error("The bundled PolyPulse analyzer currently supports Windows and Linux.");
  }
  const workspaceRoot = await realpath(
    process.env.POLYPULSE_REPO_ROOT ?? process.cwd(),
  );
  const targets = createClientTargets(workspaceRoot);
  const all = args.includes("--all");
  const requestedClient = args.find((argument) => argument.startsWith("--client="));
  let selected: ClientTarget[];

  if (all) {
    selected = targets;
  } else if (requestedClient) {
    const ids = requestedClient.slice("--client=".length).split(",");
    selected = targets.filter((target) => ids.includes(target.id));
    if (selected.length !== ids.length) {
      throw new Error(`Unknown client. Choose from: ${targets.map(({ id }) => id).join(", ")}.`);
    }
  } else {
    if (!stdin.isTTY || !stdout.isTTY) {
      throw new Error(
        "Interactive selection requires a terminal. Use `npx -y polypulse-mcp install --all` or pass `--client=<id,...>`.",
      );
    }
    console.log(`\nPolyPulse MCP installer · ${workspaceRoot}\n`);
    targets.forEach((target, index) => {
      console.log(`  ${index + 1}. ${target.label}`);
    });
    console.log("\nEnter one or more numbers separated by commas, or `all`.");
    const readline = createInterface({ input: stdin, output: stdout });
    try {
      const answer = await readline.question("> ");
      selected = parseClientSelection(answer, targets);
    } finally {
      readline.close();
    }
  }

  for (const target of selected) {
    await writeClientConfig(target);
    console.log(`Connected ${target.label}: ${target.configPath}`);
  }
  console.log("\nRestart or reload the selected AI clients to load PolyPulse MCP.");
}

export function printInstallHelp(): void {
  console.log(
    [
      "PolyPulse MCP installer",
      "",
      "  npx -y polypulse-mcp install                 Choose AI clients interactively",
      "  npx -y polypulse-mcp install --all           Configure all supported clients",
      "  npx -y polypulse-mcp install --client=vscode,cursor",
      "",
      "Supported: GitHub Copilot CLI, VS Code, Cursor, Claude Code, Claude Desktop, Windsurf, Gemini CLI.",
      "Project-scoped configs use the current directory; global configs work from the current workspace.",
    ].join("\n"),
  );
}
