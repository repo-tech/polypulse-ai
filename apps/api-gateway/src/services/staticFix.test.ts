import assert from "node:assert/strict";
import test from "node:test";
import { buildTargetedStaticFix } from "./staticFix.js";

test("builds per-finding fixes without copying a unified diff", () => {
  const fix = buildTargetedStaticFix(
    [
      {
        rule: "rust-unwrap",
        line: 14,
        column: 20,
        fileName: "src/storage.rs",
      },
      {
        rule: "console-output",
        line: 8,
        column: 5,
        fileName: "src/App.java",
      },
    ],
    "fallback.ts",
  );

  assert.match(fix, /src\/storage\.rs:14:20/);
  assert.match(fix, /Propagate the error/);
  assert.match(fix, /src\/App\.java:8:5/);
  assert.match(fix, /structured logger/);
  assert.doesNotMatch(fix, /diff --git|^\+\+\+/m);
});
