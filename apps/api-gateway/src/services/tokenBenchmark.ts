import { getEncoding } from "js-tiktoken";

const encoding = getEncoding("cl100k_base");
const COST_USD_PER_MILLION_TOKENS = 5;

export const COMPACT_REVIEW_SYSTEM_PROMPT = [
  "Review the changed code context and validate every supplied static finding.",
  "Return structured findings with severity, title, detail, location, and a ready-to-apply replacement.",
  "suggestedAutoFix must contain runnable replacement code in a language-tagged fenced code block, not instructions or placeholder comments.",
  "For C memory APIs, use a known destination capacity, check snprintf truncation, and preserve the function's error behavior.",
  "Keep fixes minimal; never repeat the full input or produce a unified diff.",
].join("\n");

export interface TokenBenchmark {
  standardToolTokens: number;
  polypulseTokens: number;
  tokensSaved: number;
  reductionPercent: number;
  estimatedUsdSavedPer1kRuns: number;
}

export interface RustContextResult {
  optimizedContext: string;
  requiresLlm: boolean;
  findings: unknown[];
  staticFindings?: unknown[];
}

export function buildCompactReviewPrompt(rustResult: RustContextResult): string {
  const findings = rustResult.staticFindings ?? rustResult.findings;
  return `Static findings: ${JSON.stringify(findings)}\nChanged code context:\n${rustResult.optimizedContext}`;
}

export function benchmarkTokens(
  rawCodeOrDiff: string,
  rustResult: RustContextResult,
): TokenBenchmark {
  const standardPrompt = `You are a senior code reviewer. Analyze the entire code or diff below for security vulnerabilities, correctness, reliability, concurrency problems, performance, maintainability, and style. Explain each issue, its impact, affected location, and provide a corrected complete code snippet.\n\n${rawCodeOrDiff}`;
  const compactPrompt = buildCompactReviewPrompt(rustResult);

  const standardToolTokens = encoding.encode(standardPrompt).length;
  const staticFindings = rustResult.staticFindings ?? rustResult.findings;
  const tinySnippet = standardToolTokens < 180 && staticFindings.length === 0;
  const compactTokens = encoding.encode(
    `${COMPACT_REVIEW_SYSTEM_PROMPT}\n${tinySnippet ? rustResult.optimizedContext : compactPrompt}`,
  ).length;
  const polypulseTokens = rustResult.requiresLlm
    ? Math.min(standardToolTokens, compactTokens)
    : 0;
  const tokensSaved = standardToolTokens - polypulseTokens;

  return {
    standardToolTokens,
    polypulseTokens,
    tokensSaved,
    reductionPercent:
      standardToolTokens === 0 ? 0 : (tokensSaved / standardToolTokens) * 100,
    estimatedUsdSavedPer1kRuns:
      (tokensSaved * 1_000 * COST_USD_PER_MILLION_TOKENS) / 1_000_000,
  };
}
