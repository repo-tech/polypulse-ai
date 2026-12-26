import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTargetedStaticFix,
  type StaticFixContext,
  type StaticFixFinding,
} from "./staticFix.js";

function buildFix(
  finding: StaticFixFinding,
  language: string,
  code: string,
): string {
  const context: StaticFixContext = {
    defaultFileName: finding.fileName ?? "src/example",
    defaultLanguage: language,
    defaultCode: code,
  };
  return buildTargetedStaticFix([finding], context);
}

test("generates a bounded replacement function for the C memory sample", () => {
  const code = `#include <string.h>

void copy_name(char *destination, const char *name) {
    strcpy(destination, name);
}`;
  const fix = buildFix(
    {
      rule: "unsafe-memory-api",
      line: 4,
      column: 5,
      fileName: "src/memory.c",
      snippet: "strcpy(destination, name);",
    },
    "c",
    code,
  );

  assert.match(fix, /int copy_name\(char \*destination, size_t destination_size, const char \*name\)/);
  assert.match(fix, /snprintf\(destination, destination_size, "%s", name\)/);
  assert.match(fix, /\(size_t\)written >= destination_size/);
  assert.doesNotMatch(fix, /strcpy|Change only this finding/);
});

test("generates environment-based secret replacement code", () => {
  const fix = buildFix(
    {
      rule: "hardcoded-secret",
      line: 1,
      column: 7,
      snippet: 'const API_KEY = "sk-demo-key-12345678";',
    },
    "typescript",
    'const API_KEY = "sk-demo-key-12345678";',
  );

  assert.match(fix, /process\.env\.API_KEY/);
  assert.match(fix, /throw new Error/);
  assert.doesNotMatch(fix, /sk-demo-key/);
});

test("batches Prisma lookups instead of querying inside the loop", () => {
  const code = `const users = [];
for (const id of ids) {
  const user = await db.user.findUnique({ where: { id } });
  users.push(user);
}`;
  const fix = buildFix(
    { rule: "n-plus-one", line: 3, column: 3 },
    "typescript",
    code,
  );

  assert.match(
    fix,
    /const users = await db\.user\.findMany\(\{ where: \{ id: \{ in: ids \} \} \}\);/,
  );
  assert.doesNotMatch(fix, /findUnique|Change only this finding/);
});

test("propagates Rust errors rather than panicking", () => {
  const fix = buildFix(
    {
      rule: "rust-unwrap",
      line: 4,
      column: 17,
      snippet: "let value = some_result.unwrap();",
    },
    "rust",
    "let value = some_result.unwrap();",
  );

  assert.match(fix, /let value = some_result\?;/);
  assert.doesNotMatch(fix, /\.unwrap\(\)|Change only this finding/);
});

test("returns a Result from a Rust function when an Option can be empty", () => {
  const code = `fn render(items: Vec<String>) -> String {
    for item in &items {
        println!("{}", item.clone());
    }
    items.first().unwrap().clone()
}`;
  const fix = buildFix(
    {
      rule: "rust-unwrap",
      line: 5,
      column: 17,
      snippet: "items.first().unwrap().clone()",
    },
    "rust",
    code,
  );

  assert.match(fix, /Result<String, &'static str>/);
  assert.match(fix, /items\.first\(\)\.cloned\(\)\.ok_or\("value is missing"\)/);
  assert.doesNotMatch(fix, /\.unwrap\(\)/);
});

test("uses a bound SQL parameter", () => {
  const fix = buildFix(
    {
      rule: "sql-injection",
      line: 1,
      column: 1,
      snippet: 'const query = "SELECT * FROM users WHERE id = " + userId;',
    },
    "typescript",
    'const query = "SELECT * FROM users WHERE id = " + userId;',
  );

  assert.match(fix, /WHERE id = \$1/);
  assert.match(fix, /\[userId\]/);
  assert.doesNotMatch(fix, / \+ userId/);
});

test("parses Python literals without executing input", () => {
  const fix = buildFix(
    {
      rule: "eval-exec",
      line: 2,
      column: 12,
      snippet: "return eval(payload)",
    },
    "python",
    "return eval(payload)",
  );

  assert.match(fix, /ast\.literal_eval\(payload\)/);
  assert.doesNotMatch(fix, /\beval\(/);
});
