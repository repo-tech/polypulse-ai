import assert from "node:assert/strict";
import test from "node:test";
import { dominantLanguage, parseGitHubDiff } from "./githubDiff.js";

test("parses actual changed paths and selects the dominant source language", () => {
  const diff = [
    "diff --git a/src/api.ts b/src/api.ts",
    "--- a/src/api.ts",
    "+++ b/src/api.ts",
    "@@ -1 +1 @@",
    "-const oldValue = 1;",
    "+const newValue = 2;",
    "diff --git a/src/worker.ts b/src/worker.ts",
    "--- a/src/worker.ts",
    "+++ b/src/worker.ts",
    "@@ -1 +1 @@",
    "-const oldValue = 1;",
    "+const newValue = 2;",
    "diff --git a/src/lib.rs b/src/lib.rs",
    "--- a/src/lib.rs",
    "+++ b/src/lib.rs",
    "@@ -1 +1 @@",
    "-fn old() {}",
    "+fn new() {}",
  ].join("\n");

  const files = parseGitHubDiff(diff);

  assert.deepEqual(files.map((file) => file.fileName), [
    "src/api.ts",
    "src/worker.ts",
    "src/lib.rs",
  ]);
  assert.equal(dominantLanguage(files), "typescript");
});

test("parses quoted paths and ignores deleted or unsupported files", () => {
  const diff = [
    'diff --git "a/src/my service.ts" "b/src/my service.ts"',
    '--- "a/src/my service.ts"',
    '+++ "b/src/my service.ts"',
    "@@ -1 +1 @@",
    "-const oldValue = 1;",
    "+const newValue = 2;",
    "diff --git a/removed.py b/removed.py",
    "--- a/removed.py",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-print('gone')",
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1 +1 @@",
    "-old",
    "+new",
  ].join("\n");

  const files = parseGitHubDiff(diff);

  assert.deepEqual(files.map((file) => file.fileName), ["src/my service.ts"]);
  assert.equal(files[0]?.language, "typescript");
});
