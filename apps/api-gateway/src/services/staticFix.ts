export interface StaticFixFinding {
  rule: string;
  line: number;
  column: number;
  fileName?: string;
  snippet?: string;
}

export interface StaticFixSourceFile {
  fileName: string;
  language: string;
  code: string;
}

export interface StaticFixContext {
  defaultFileName: string;
  defaultLanguage: string;
  defaultCode: string;
  files?: StaticFixSourceFile[];
}

export function staticFixSuggestion(rule: string): string {
  switch (rule) {
    case "hardcoded-secret":
      return "Load the credential from an environment variable or secret manager.";
    case "rust-unwrap":
    case "rust-expect":
      return "Propagate or handle the error instead of panicking on production input.";
    case "console-output":
      return "Use the application's structured logger or remove debug-only output.";
    case "n-plus-one-await":
    case "n-plus-one":
      return "Fetch related records in one batch instead of issuing a query per item.";
    case "dynamic-eval":
    case "eval-exec":
      return "Parse data or dispatch through an explicit allowlist instead of executing input.";
    case "rust-unsafe":
      return "Prefer a safe API or validate the safety invariants around the unsafe operation.";
    case "unsafe-memory-api":
      return "Use a bounded copy and handle truncation explicitly.";
    case "sql-injection":
      return "Bind user input as a query parameter instead of concatenating it into SQL.";
    default:
      return "No rule-specific description is available.";
  }
}

function normalizeLanguage(language: string): string {
  const normalized = language.toLowerCase();
  if (normalized === "js" || normalized === "jsx") return "javascript";
  if (normalized === "ts" || normalized === "tsx") return "typescript";
  if (normalized === "py") return "python";
  if (normalized === "rs") return "rust";
  if (normalized === "c++" || normalized === "cc" || normalized === "cxx") {
    return "cpp";
  }
  if (normalized === "cs" || normalized === "c#") return "csharp";
  return normalized;
}

function sourceForFinding(
  finding: StaticFixFinding,
  context: StaticFixContext,
): StaticFixSourceFile {
  const fileName = finding.fileName ?? context.defaultFileName;
  const file = context.files?.find((candidate) => candidate.fileName === fileName);
  if (file) return file;
  return {
    fileName,
    language: context.defaultLanguage,
    code: context.defaultCode,
  };
}

function codeAtFinding(
  finding: StaticFixFinding,
  source: StaticFixSourceFile,
): string {
  return (
    finding.snippet?.trim() ||
    source.code.split(/\r?\n/)[finding.line - 1]?.trim() ||
    ""
  );
}

function formatFix(
  finding: StaticFixFinding,
  source: StaticFixSourceFile,
  code: string,
): string {
  return `${source.fileName}:${finding.line}:${finding.column} · ${finding.rule}\n\`\`\`${normalizeLanguage(source.language)}\n${code}\n\`\`\``;
}

function cMemoryReplacement(
  snippet: string,
  source: StaticFixSourceFile,
  lineNumber: number,
): string {
  const call = snippet.match(/\b(strcpy|sprintf|gets)\s*\(([^)]*)\)/);
  const operation = call?.[1];
  const args = call?.[2]
    ?.split(",")
    .map((argument) => argument.trim().replace(/^&/, ""));
  const destination =
    args?.[0]?.match(/^[A-Za-z_]\w*$/)?.[0] ?? "destination";
  const sourceValue =
    args?.[1]?.match(/^[A-Za-z_]\w*$/)?.[0] ?? "source";
  const lines = source.code.split(/\r?\n/);
  const findingIndex = lineNumber - 1;
  let signatureIndex = -1;
  let signatureMatch: RegExpMatchArray | null = null;
  const signaturePattern =
    /^\s*(?:(?:static|inline|extern)\s+)*(?:[A-Za-z_]\w*(?:\s*\*)?\s+)+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/;

  for (
    let index = Math.min(findingIndex, lines.length - 1);
    index >= 0;
    index -= 1
  ) {
    const match = lines[index]?.match(signaturePattern);
    if (match) {
      signatureIndex = index;
      signatureMatch = match;
      break;
    }
  }

  if (operation === "strcpy" && signatureMatch && signatureIndex >= 0) {
    let braceDepth = 0;
    let functionEnd = -1;
    for (let index = signatureIndex; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      braceDepth += (line.match(/\{/g) ?? []).length;
      braceDepth -= (line.match(/\}/g) ?? []).length;
      if (braceDepth === 0) {
        functionEnd = index;
        break;
      }
    }
    const bodyStatements =
      functionEnd > signatureIndex
        ? lines
            .slice(signatureIndex + 1, functionEnd)
            .map((line) => line.replace(/\/\/.*$/, "").trim())
            .filter(Boolean)
        : [];
    const isSingleCopyFunction =
      functionEnd > findingIndex &&
      bodyStatements.every(
        (line) => /\bstrcpy\s*\(/.test(line) || /^return\s*;$/.test(line),
      );

    if (!isSingleCopyFunction) {
      return cCopyHelper(destination, sourceValue);
    }

    const functionName = signatureMatch[1]!;
    const parameters = signatureMatch[2]!.split(",").map((parameter) => parameter.trim());
    const destinationParameterIndex = parameters.findIndex((parameter) =>
      new RegExp(`\\b${destination}\\b`).test(parameter),
    );
    const existingSizeParameter = parameters.find((parameter) =>
      /\b(?:size|length|capacity)\w*\b/i.test(parameter),
    );
    const sizeName =
      existingSizeParameter?.match(/\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*$/)?.[1] ??
      `${destination}_size`;

    if (!existingSizeParameter && destinationParameterIndex >= 0) {
      parameters.splice(destinationParameterIndex + 1, 0, `size_t ${sizeName}`);
    }

    const staticPrefix = /^\s*(?:static)\s/.test(lines[signatureIndex] ?? "")
      ? "static "
      : "";

    return [
      "#include <stddef.h>",
      "#include <stdio.h>",
      "",
      `${staticPrefix}int ${functionName}(${parameters.join(", ")}) {`,
      `    if (${destination} == NULL || ${sourceValue} == NULL || ${sizeName} == 0) {`,
      "        return -1;",
      "    }",
      "",
      `    int written = snprintf(${destination}, ${sizeName}, "%s", ${sourceValue});`,
      `    if (written < 0 || (size_t)written >= ${sizeName}) {`,
      `        ${destination}[0] = '\\0';`,
      "        return -1;",
      "    }",
      "",
      "    return 0;",
      "}",
    ].join("\n");
  }

  if (operation === "gets") {
    return [
      "#include <limits.h>",
      "#include <stdio.h>",
      "#include <string.h>",
      "",
      "static int read_line_bounded(char *destination, size_t capacity, FILE *input) {",
      "    if (destination == NULL || input == NULL || capacity == 0 || capacity > INT_MAX) {",
      "        return -1;",
      "    }",
      "    if (fgets(destination, (int)capacity, input) == NULL) {",
      "        return -1;",
      "    }",
      "    size_t length = strlen(destination);",
      "    if (length > 0 && destination[length - 1] == '\\n') {",
      "        destination[length - 1] = '\\0';",
      "    }",
      "    return 0;",
      "}",
    ].join("\n");
  }

  if (operation === "sprintf") {
    return [
      "#include <stdarg.h>",
      "#include <stddef.h>",
      "#include <stdio.h>",
      "",
      "static int format_bounded(char *destination, size_t capacity, const char *format, ...) {",
      "    if (destination == NULL || format == NULL || capacity == 0) {",
      "        return -1;",
      "    }",
      "    va_list arguments;",
      "    va_start(arguments, format);",
      "    int written = vsnprintf(destination, capacity, format, arguments);",
      "    va_end(arguments);",
      "    if (written < 0 || (size_t)written >= capacity) {",
      "        destination[0] = '\\0';",
      "        return -1;",
      "    }",
      "    return 0;",
      "}",
    ].join("\n");
  }

  return cCopyHelper(destination, sourceValue);
}

function cCopyHelper(destination: string, source: string): string {
  return [
    "#include <stddef.h>",
    "#include <stdio.h>",
    "",
    `static int copy_string(char *${destination}, size_t ${destination}_size, const char *${source}) {`,
    `    if (${destination} == NULL || ${source} == NULL || ${destination}_size == 0) {`,
    "        return -1;",
    "    }",
    "",
    `    int written = snprintf(${destination}, ${destination}_size, "%s", ${source});`,
    `    if (written < 0 || (size_t)written >= ${destination}_size) {`,
    `        ${destination}[0] = '\\0';`,
    "        return -1;",
    "    }",
    "",
    "    return 0;",
    "}",
  ].join("\n");
}

function hardcodedSecretReplacement(
  language: string,
  snippet: string,
): string {
  const variable =
    snippet.match(/(?:const|let|var)\s+([A-Za-z_$]\w*)\s*=/)?.[1] ??
    snippet.match(/\b([A-Za-z_$]\w*)\s*=/)?.[1] ??
    "api_key";
  const envName = variable
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toUpperCase();

  switch (language) {
    case "javascript":
    case "typescript":
      return `const ${variable} = process.env.${envName};\nif (!${variable}) {\n    throw new Error("${envName} is required");\n}`;
    case "python":
      return `import os\n${variable} = os.environ["${envName}"]`;
    case "rust":
      return `let ${variable} = std::env::var("${envName}")?;`;
    case "go":
      return `value, ok := os.LookupEnv("${envName}")\nif !ok || value == "" {\n    return fmt.Errorf("${envName} is required")\n}\n${variable} := value`;
    case "java":
      return `String ${variable} = System.getenv("${envName}");\nif (${variable} == null || ${variable}.isBlank()) {\n    throw new IllegalStateException("${envName} is required");\n}`;
    case "csharp":
      return `var ${variable} = Environment.GetEnvironmentVariable("${envName}")\n    ?? throw new InvalidOperationException("${envName} is required");`;
    default:
      return `const char *${variable} = getenv("${envName}");`;
  }
}

function nPlusOneReplacement(
  language: string,
  sourceCode: string,
): string {
  if (language === "javascript" || language === "typescript") {
    const loop = sourceCode.match(
      /for\s*\(\s*(?:const|let)\s+[A-Za-z_$]\w*\s+of\s+([A-Za-z_$]\w*)\s*\)/,
    );
    const model = sourceCode.match(
      /await\s+(db(?:\.[A-Za-z_$]\w*)+)\.findUnique\s*\(\s*\{\s*where\s*:\s*\{\s*([A-Za-z_$]\w*)\s*\}\s*\}\s*\)/,
    );
    const resultName = sourceCode.match(/([A-Za-z_$]\w*)\.push\(/)?.[1];
    if (loop && model && resultName) {
      return `const ${resultName} = await ${model[1]}.findMany({ where: { ${model[2]}: { in: ${loop[1]} } } });`;
    }
    return "const records = await db.record.findMany({ where: { id: { in: ids } } });";
  }

  if (language === "python") {
    return "records = session.scalars(select(Record).where(Record.id.in_(record_ids))).all()";
  }
  if (language === "rust") {
    return 'let records = sqlx::query_as::<_, Record>("SELECT * FROM records WHERE id = ANY($1)")\n    .bind(&record_ids)\n    .fetch_all(&pool)\n    .await?;';
  }
  if (language === "java") {
    return "List<User> users = userRepository.findAllById(userIds);";
  }
  if (language === "go") {
    return 'rows, err := db.QueryContext(ctx, "SELECT id, name FROM records WHERE id = ANY($1)", pq.Array(ids))\nif err != nil {\n    return nil, err\n}\ndefer rows.Close()';
  }
  return "const records = await repository.findManyByIds(recordIds);";
}

function sqlInjectionReplacement(language: string): string {
  switch (language) {
    case "javascript":
    case "typescript":
      return 'const { rows } = await db.query("SELECT * FROM users WHERE id = $1", [userId]);';
    case "python":
      return 'cursor.execute("SELECT * FROM users WHERE id = ?", (user_id,))';
    case "rust":
      return 'let user = sqlx::query("SELECT * FROM users WHERE id = $1")\n    .bind(user_id)\n    .fetch_one(&pool)\n    .await?;';
    case "java":
      return [
        'String sql = "SELECT * FROM users WHERE name = ?";',
        "try (PreparedStatement statement = connection.prepareStatement(sql)) {",
        "    statement.setString(1, name);",
        "    try (ResultSet resultSet = statement.executeQuery()) {",
        "        while (resultSet.next()) {",
        '            System.out.println(resultSet.getString("name"));',
        "        }",
        "    }",
        "}",
      ].join("\n");
    case "go":
      return 'row := db.QueryRowContext(ctx, "SELECT name FROM users WHERE id = $1", userID)\nif err := row.Scan(&name); err != nil {\n    return err\n}';
    case "csharp":
      return [
        'using var command = new SqlCommand("SELECT * FROM users WHERE id = @id", connection);',
        'command.Parameters.Add("@id", SqlDbType.Int).Value = userId;',
        "using var reader = command.ExecuteReader();",
      ].join("\n");
    default:
      return 'const result = await db.query("SELECT * FROM users WHERE id = $1", [userId]);';
  }
}

function evalExecReplacement(language: string, snippet: string): string {
  const operand =
    snippet.match(/\b(?:eval|exec)\s*\(([^)]+)\)/)?.[1]?.trim() ?? "input";
  if (language === "python") {
    const expression = snippet.includes("return")
      ? `return ast.literal_eval(${operand})`
      : `ast.literal_eval(${operand})`;
    return `import ast\n${expression}`;
  }
  if (language === "javascript" || language === "typescript") {
    return snippet.includes("return")
      ? `return JSON.parse(${operand});`
      : `JSON.parse(${operand});`;
  }
  return language === "rust"
    ? `let value: serde_json::Value = serde_json::from_str(&${operand})?;`
    : "const value = JSON.parse(input);";
}

function rustUnwrapReplacement(
  snippet: string,
  sourceCode: string,
  lineNumber: number,
): string {
  const lines = sourceCode.split(/\r?\n/);
  const findingIndex = lineNumber - 1;
  const functionPattern =
    /^\s*(?:pub\s+)?(?:async\s+)?fn\s+[A-Za-z_]\w*\s*\([^)]*\)\s*(?:->\s*([^{]+?))?\s*\{/;
  let functionStart = -1;
  let functionMatch: RegExpMatchArray | null = null;

  for (let index = Math.min(findingIndex, lines.length - 1); index >= 0; index -= 1) {
    const match = lines[index]?.match(functionPattern);
    if (match) {
      functionStart = index;
      functionMatch = match;
      break;
    }
  }

  if (functionMatch && functionStart >= 0) {
    let braceDepth = 0;
    let functionEnd = -1;
    for (let index = functionStart; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      braceDepth += (line.match(/\{/g) ?? []).length;
      braceDepth -= (line.match(/\}/g) ?? []).length;
      if (braceDepth === 0) {
        functionEnd = index;
        break;
      }
    }

    const returnType = functionMatch[1]?.trim();
    let lastBodyLine = -1;
    for (let index = functionEnd - 1; index > functionStart; index -= 1) {
      if (lines[index]?.trim()) {
        lastBodyLine = index;
        break;
      }
    }
    const optionExpression = snippet.match(
      /^(\s*)([\w.]+)\.first\(\)\.unwrap\(\)\.clone\(\);?\s*$/,
    );
    if (
      functionEnd > findingIndex &&
      lastBodyLine === findingIndex &&
      returnType &&
      !/^(?:Result|Option)\s*</.test(returnType) &&
      optionExpression
    ) {
      const output = lines.slice(functionStart, functionEnd + 1);
      output[0] = (output[0] ?? "").replace(
        `-> ${returnType}`,
        `-> Result<${returnType}, &'static str>`,
      );
      output[findingIndex - functionStart] =
        `${optionExpression[1]}${optionExpression[2]}.first().cloned().ok_or("value is missing")`;
      return output.join("\n");
    }
  }

  return snippet
    .replace(/\.unwrap\s*\(\s*\)/g, "?")
    .replace(/\.expect\s*\(\s*("[^"]*")\s*\)/g, "?");
}

function replacementForFinding(
  finding: StaticFixFinding,
  source: StaticFixSourceFile,
  snippet: string,
): string {
  const language = normalizeLanguage(source.language);

  switch (finding.rule) {
    case "unsafe-memory-api":
      return cMemoryReplacement(snippet, source, finding.line);
    case "hardcoded-secret":
      return hardcodedSecretReplacement(language, snippet);
    case "n-plus-one":
    case "n-plus-one-await":
      return nPlusOneReplacement(language, source.code);
    case "rust-unwrap":
    case "rust-expect":
      return rustUnwrapReplacement(snippet, source.code, finding.line);
    case "sql-injection":
      return sqlInjectionReplacement(language);
    case "eval-exec":
    case "dynamic-eval":
      return evalExecReplacement(language, snippet);
    default:
      return snippet;
  }
}

export function buildTargetedStaticFix(
  findings: StaticFixFinding[],
  context: StaticFixContext,
): string {
  return findings
    .map((finding) => {
      const source = sourceForFinding(finding, context);
      const snippet = codeAtFinding(finding, source);
      const replacement = replacementForFinding(finding, source, snippet);
      return formatFix(finding, source, replacement);
    })
    .join("\n\n");
}
