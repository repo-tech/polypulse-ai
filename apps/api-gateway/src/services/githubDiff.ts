export interface GitHubDiffFile {
  fileName: string;
  language: string;
  code: string;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  rs: "rust",
  py: "python",
  go: "go",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
};

function readGitPath(line: string, start: number): { value: string; next: number } | undefined {
  if (line[start] === '"') {
    let end = start + 1;
    let escaped = false;
    while (end < line.length) {
      const character = line[end];
      if (!escaped && character === '"') {
        return {
          value: decodeGitQuotedPath(line.slice(start + 1, end)),
          next: end + 1,
        };
      }
      if (!escaped && character === "\\") {
        escaped = true;
      } else {
        escaped = false;
      }
      end += 1;
    }
    return undefined;
  }

  const end = line.indexOf(" ", start);
  return end === -1
    ? { value: line.slice(start), next: line.length }
    : { value: line.slice(start, end), next: end };
}

function decodeGitQuotedPath(value: string): string {
  return value.replace(/\\([0-7]{1,3}|.)/g, (_match, escaped: string) => {
    if (/^[0-7]{1,3}$/.test(escaped)) {
      return String.fromCharCode(Number.parseInt(escaped, 8));
    }
    const escapes: Record<string, string> = {
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\v",
    };
    return escapes[escaped] ?? escaped;
  });
}

function pathsFromDiffHeader(line: string): { oldPath: string; newPath: string } | undefined {
  const prefix = "diff --git ";
  if (!line.startsWith(prefix)) return undefined;

  const oldToken = readGitPath(line, prefix.length);
  if (!oldToken) return undefined;
  const newStart = oldToken.next + (line[oldToken.next] === " " ? 1 : 0);
  const newToken = readGitPath(line, newStart);
  if (!newToken || newToken.next !== line.length) return undefined;

  return {
    oldPath: oldToken.value.startsWith("a/") ? oldToken.value.slice(2) : oldToken.value,
    newPath: newToken.value.startsWith("b/") ? newToken.value.slice(2) : newToken.value,
  };
}

function pathFromMarker(line: string): string | undefined {
  const value = line.slice("+++ ".length);
  if (value === "/dev/null") return undefined;
  if (value.startsWith('"')) {
    const token = readGitPath(value, 0)?.value;
    return token?.startsWith("b/") ? token.slice(2) : undefined;
  }
  return value.startsWith("b/") ? value.slice(2) : undefined;
}

function languageForPath(fileName: string): string | undefined {
  const extension = fileName.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase();
  return extension ? LANGUAGE_BY_EXTENSION[extension] : undefined;
}

export function parseGitHubDiff(diff: string): GitHubDiffFile[] {
  const starts = [...diff.matchAll(/^diff --git /gm)].map((match) => match.index!);
  const files: GitHubDiffFile[] = [];

  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]!;
    const end = starts[index + 1] ?? diff.length;
    const code = diff.slice(start, end);
    const lines = code.split(/\r?\n/);
    const paths = pathsFromDiffHeader(lines[0] ?? "");
    if (!paths) continue;

    const newFileMarker = lines.find((line) => line.startsWith("+++ "));
    const fileName = newFileMarker
      ? pathFromMarker(newFileMarker)
      : paths.newPath;
    if (!fileName) continue;

    const language = languageForPath(fileName);
    if (language) files.push({ code, fileName, language });
  }

  return files;
}

export function dominantLanguage(files: GitHubDiffFile[]): string | undefined {
  const counts = new Map<string, number>();
  let dominant: string | undefined;
  let highestCount = 0;
  for (const file of files) {
    const count = (counts.get(file.language) ?? 0) + 1;
    counts.set(file.language, count);
    if (count > highestCount) {
      dominant = file.language;
      highestCount = count;
    }
  }
  return dominant;
}
