export interface StaticFixFinding {
  rule: string;
  line: number;
  column: number;
  fileName?: string;
}

export function staticFixSuggestion(rule: string): string {
  switch (rule) {
    case "hardcoded-secret":
      return "Remove the credential literal and load it from an environment variable or secret manager.";
    case "rust-unwrap":
    case "rust-expect":
      return "Propagate the error with `?` where the function returns Result, or handle the error explicitly.";
    case "console-output":
      return "Replace direct console output with the application's structured logger, or remove it if it is debug-only.";
    case "n-plus-one-await":
      return "Batch the database operation or use a bounded concurrent query instead of awaiting each item in the loop.";
    case "dynamic-eval":
      return "Replace eval with explicit parsing or a fixed dispatch table; do not execute input as source code.";
    case "rust-unsafe":
      return "Prefer a safe API; otherwise isolate the unsafe operation and document and validate its safety invariants.";
    default:
      return "Change only this finding's code at the reported location; preserve the surrounding implementation.";
  }
}

export function buildTargetedStaticFix(
  findings: StaticFixFinding[],
  defaultFileName: string,
): string {
  return findings
    .map(
      (finding) =>
        `// ${finding.fileName ?? defaultFileName}:${finding.line}:${finding.column} · ${finding.rule}\n${staticFixSuggestion(finding.rule)}`,
    )
    .join("\n\n");
}
