import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [subcommand, ...arguments_] = process.argv.slice(2);
if (!subcommand) {
  console.error("Usage: node scripts/cargo.mjs <cargo-subcommand> [arguments...]");
  process.exit(2);
}
const cargoArgs = [
  subcommand,
  "--manifest-path",
  "apps/rust-analyzer/Cargo.toml",
  ...arguments_,
];
let command = "cargo";
let commandArgs = cargoArgs;
let cwd = repoRoot;

if (process.platform === "win32") {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(repoRoot);
  if (!match) {
    console.error(`Cannot map repository path to WSL: ${repoRoot}`);
    process.exit(2);
  }
  const wslRoot = `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, "/")}`;
  const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
  const shellCommand = [
    'source "$HOME/.cargo/env"',
    `cd ${quote(wslRoot)}`,
    `cargo ${cargoArgs.map(quote).join(" ")}`,
  ].join(" && ");
  command = "wsl";
  commandArgs = ["bash", "-lc", shellCommand];
  cwd = process.cwd();
}

const child = spawn(command, commandArgs, {
  cwd,
  stdio: "inherit",
  windowsHide: true,
});

child.once("error", (error) => {
  console.error(`Unable to start cargo: ${error.message}`);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) {
    console.error(`cargo was terminated by ${signal}`);
    process.exitCode = 1;
  } else {
    process.exitCode = code ?? 1;
  }
});
