export function shouldSkipAiReview(
  rustRequiresLlm: boolean,
  hasLiveProvider: boolean,
): boolean {
  return !rustRequiresLlm && !hasLiveProvider;
}

export function ensureRunnableAutoFix(
  modelFix: string,
  language: string,
  deterministicFix: string,
): string {
  const normalized = modelFix.trim();
  const isPlaceholder =
    /change only this finding|replace this finding|provide a code patch|insert code here/i.test(
      normalized,
    );
  if (!isPlaceholder && /```[\w#+.-]*\s*\n[\s\S]+?\n```/.test(normalized)) {
    return normalized;
  }

  if (!isPlaceholder && /[;{}()=]|=>|\b(?:return|const|let|fn|def)\b/.test(normalized)) {
    return `\`\`\`${language}\n${normalized}\n\`\`\``;
  }
  if (deterministicFix) return deterministicFix;
  throw new Error("AI provider returned no runnable auto-fix code.");
}
