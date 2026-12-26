import assert from "node:assert/strict";
import test from "node:test";
import { runChildProcess } from "./childProcess.js";

test("writes payload and closes child stdin immediately", async () => {
  const script =
    "let value='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>value+=chunk);process.stdin.on('end',()=>process.stdout.write(value));";
  const payload = JSON.stringify({ code: "const ready = true" });
  const result = await runChildProcess({
    command: process.execPath,
    args: ["-e", script],
    cwd: process.cwd(),
    payload,
  });

  assert.equal(result.stdout, payload);
});

test("kills a stalled child and rejects at the configured timeout", async () => {
  await assert.rejects(
    runChildProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000)"],
      cwd: process.cwd(),
      payload: "{}",
      timeoutMs: 80,
    }),
    /Child process timed out after 80 ms/,
  );
});

test("reports child stderr and nonzero exit codes", async () => {
  await assert.rejects(
    runChildProcess({
      command: process.execPath,
      args: ["-e", "process.stderr.write('failed');process.exit(2)"],
      cwd: process.cwd(),
      payload: "",
    }),
    /exited with code 2: failed/,
  );
});
