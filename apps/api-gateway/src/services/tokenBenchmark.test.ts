import assert from "node:assert/strict";
import test from "node:test";
import { getEncoding } from "js-tiktoken";
import { benchmarkTokens } from "./tokenBenchmark.js";

const encoding = getEncoding("cl100k_base");

test("uses real cl100k tokenization and the verbose baseline prompt", () => {
  const raw = "export function add(a: number, b: number) { return a + b; }";
  const result = benchmarkTokens(raw, {
    optimizedContext: "export function add(a: number, b: number)",
    requiresLlm: true,
    findings: [],
  });
  const standardPrompt = `You are a senior code reviewer. Analyze the entire code or diff below for security vulnerabilities, correctness, reliability, concurrency problems, performance, maintainability, and style. Explain each issue, its impact, affected location, and provide a corrected complete code snippet.\n\n${raw}`;

  assert.equal(result.standardToolTokens, encoding.encode(standardPrompt).length);
  assert.ok(result.polypulseTokens > 0);
  assert.equal(result.tokensSaved, result.standardToolTokens - result.polypulseTokens);
  assert.equal(
    result.estimatedUsdSavedPer1kRuns,
    (result.tokensSaved * 1_000 * 5) / 1_000_000,
  );
});

test("caps a tiny clean snippet benchmark at the standard token count", () => {
  const raw = "const ready = true;\nexport function isReady() { return ready; }";
  const result = benchmarkTokens(raw, {
    optimizedContext: "export function isReady()",
    requiresLlm: true,
    findings: [],
    staticFindings: [],
  });

  assert.ok(result.standardToolTokens < 180);
  assert.ok(result.polypulseTokens <= result.standardToolTokens);
  assert.ok(result.tokensSaved >= 0);
});

test("returns zero PolyPulse tokens when static analysis short-circuits the LLM", () => {
  const result = benchmarkTokens("large input", {
    optimizedContext: "hardcoded key",
    requiresLlm: false,
    findings: [{ rule: "hardcoded-secret" }],
  });

  assert.equal(result.polypulseTokens, 0);
  assert.equal(result.tokensSaved, result.standardToolTokens);
});

test("reduces a large unified diff by at least 75% with a concise context", () => {
  const raw = Array.from(
    { length: 80 },
    (_, index) =>
      `@@ -${index + 1},8 +${index + 1},8 @@\n context_${index} = unchanged_value\n-const old${index} = expensiveOperation();\n+const changed${index} = await fetchDataAndTransformPayload(${index});`,
  ).join("\n");
  const result = benchmarkTokens(raw, {
    optimizedContext: "export async function transformPayload(input: Input)",
    requiresLlm: true,
    findings: [],
  });

  assert.ok(result.reductionPercent >= 75, `${result.reductionPercent}% reduction`);
});
