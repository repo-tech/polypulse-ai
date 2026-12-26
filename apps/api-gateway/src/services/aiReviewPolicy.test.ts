import assert from "node:assert/strict";
import test from "node:test";
import {
  ensureRunnableAutoFix,
  shouldSkipAiReview,
} from "./aiReviewPolicy.js";

test("static findings do not short-circuit a configured live provider", () => {
  assert.equal(shouldSkipAiReview(false, true), false);
});

test("clean static context skips an LLM when no live provider is configured", () => {
  assert.equal(shouldSkipAiReview(false, false), true);
});

test("semantic review remains enabled when Rust requests it", () => {
  assert.equal(shouldSkipAiReview(true, false), false);
});

test("replaces a generic provider response with a concrete static patch", () => {
  const fix = ensureRunnableAutoFix(
    "// Change only this finding's code at the reported location.",
    "c",
    "```c\nsnprintf(destination, capacity, \"%s\", name);\n```",
  );

  assert.match(fix, /snprintf\(destination, capacity/);
  assert.doesNotMatch(fix, /Change only this finding/);
});

test("rejects a non-code provider response when no fallback patch exists", () => {
  assert.throws(
    () => ensureRunnableAutoFix("Review carefully before changing this.", "c", ""),
    /no runnable auto-fix code/,
  );
});
