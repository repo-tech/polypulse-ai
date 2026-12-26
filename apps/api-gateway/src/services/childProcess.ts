import { spawn } from "node:child_process";

export interface ChildProcessInput {
  command: string;
  args: string[];
  cwd: string;
  payload: string;
  timeoutMs?: number;
}

export interface ChildProcessOutput {
  stdout: string;
  stderr: string;
}

export function runChildProcess(input: ChildProcessInput): Promise<ChildProcessOutput> {
  const timeoutMs = input.timeoutMs ?? 3_000;
  return new Promise((resolve, reject) => {
    const child = spawn(input.command, input.args, {
      cwd: input.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      reject(error);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", rejectOnce);
    child.stdin.once("error", (error) => {
      child.kill("SIGKILL");
      rejectOnce(error);
    });
    child.once("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      if (exitCode !== 0) {
        reject(
          new Error(
            `Child process exited with code ${exitCode}: ${stderr || "unknown error"}`,
          ),
        );
        return;
      }
      resolve({ stdout, stderr });
    });

    killTimer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectOnce(new Error(`Child process timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    try {
      child.stdin.write(input.payload, "utf8");
      child.stdin.end();
    } catch (error) {
      child.kill("SIGKILL");
      rejectOnce(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
