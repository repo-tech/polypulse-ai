use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::{self, Read};
use std::sync::LazyLock;
use std::time::Instant;

static JS_DECLARATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)"#).unwrap());
static TS_ANY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#":\s*any\b|<any>"#).unwrap());
static LOOP_KEYWORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\b(for|while)\b"#).unwrap());
static PY_EVAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\b(eval|exec)\s*\("#).unwrap());
static PY_BARE_EXCEPT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^\s*except\s*:"#).unwrap());
static EMPTY_CATCH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bcatch\s*\([^)]*\)\s*\{\s*\}"#).unwrap());
static CPP_RAW_NEW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\bnew\s+\w+"#).unwrap());
static GO_IGNORED_ASSIGNMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"_\s*=\s*[^=]"#).unwrap());
static UNSAFE_MEMORY_API: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\b(strcpy|gets|sprintf)\s*\("#).unwrap());

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditInput {
    code: String,
    #[serde(default)]
    language: String,
    #[serde(default)]
    file_name: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Finding {
    rule: String,
    severity: String,
    message: String,
    line: usize,
    column: usize,
    snippet: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisReport {
    findings: Vec<Finding>,
    complexity_score: u32,
    execution_time_ms: f64,
    lines_analyzed: usize,
    language: String,
    file_name: String,
    optimized_context: String,
    requires_llm: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Language {
    JavaScript,
    TypeScript,
    Rust,
    Python,
    Go,
    Java,
    C,
    Cpp,
    CSharp,
}

impl Language {
    fn parse(value: &str, file_name: &str) -> Self {
        let normalized = value.trim().to_lowercase();
        match normalized.as_str() {
            "js" | "javascript" | "jsx" => Self::JavaScript,
            "ts" | "typescript" | "tsx" => Self::TypeScript,
            "rs" | "rust" => Self::Rust,
            "py" | "python" => Self::Python,
            "go" | "golang" => Self::Go,
            "java" => Self::Java,
            "c" => Self::C,
            "cpp" | "c++" | "cc" | "cxx" => Self::Cpp,
            "cs" | "csharp" | "c#" | "dotnet" => Self::CSharp,
            _ => {
                let ext = file_name
                    .rsplit_once('.')
                    .map(|(_, extension)| extension.to_lowercase())
                    .unwrap_or_default();
                match ext.as_str() {
                    "js" | "jsx" | "mjs" | "cjs" => Self::JavaScript,
                    "ts" | "tsx" | "mts" | "cts" => Self::TypeScript,
                    "rs" => Self::Rust,
                    "py" => Self::Python,
                    "go" => Self::Go,
                    "java" => Self::Java,
                    "c" | "h" => Self::C,
                    "cc" | "cpp" | "cxx" | "hpp" | "hh" => Self::Cpp,
                    "cs" => Self::CSharp,
                    _ => Self::TypeScript,
                }
            }
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::JavaScript => "javascript",
            Self::TypeScript => "typescript",
            Self::Rust => "rust",
            Self::Python => "python",
            Self::Go => "go",
            Self::Java => "java",
            Self::C => "c",
            Self::Cpp => "cpp",
            Self::CSharp => "csharp",
        }
    }

    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::JavaScript => &["js", "jsx", "mjs", "cjs"],
            Self::TypeScript => &["ts", "tsx", "mts", "cts"],
            Self::Rust => &["rs"],
            Self::Python => &["py"],
            Self::Go => &["go"],
            Self::Java => &["java"],
            Self::C => &["c", "h"],
            Self::Cpp => &["cc", "cpp", "cxx", "hpp", "hh"],
            Self::CSharp => &["cs"],
        }
    }
}

fn add_finding(
    findings: &mut Vec<Finding>,
    rule: &str,
    severity: &str,
    message: &str,
    line_no: usize,
    raw_line: &str,
    column: Option<usize>,
) {
    findings.push(Finding {
        rule: rule.to_owned(),
        severity: severity.to_owned(),
        message: message.to_owned(),
        line: line_no,
        column: column.unwrap_or_else(|| {
            raw_line
                .find(|character: char| !character.is_whitespace())
                .unwrap_or(0)
                + 1
        }),
        snippet: raw_line.trim().to_owned(),
    });
}

fn find_secret(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    for index in 0..bytes.len().saturating_sub(2) {
        if bytes[index..index + 3].eq_ignore_ascii_case(b"sk-") {
            let end = bytes[index + 3..]
                .iter()
                .take_while(|byte| byte.is_ascii_alphanumeric() || **byte == b'_' || **byte == b'-')
                .count();
            if end >= 8 {
                return Some(index);
            }
        }
    }

    let lower = text.to_ascii_lowercase();
    for marker in ["api_key", "api-key", "secret_key", "secret-key", "password"] {
        if let Some(index) = lower.find(marker) {
            let Some(offset) = lower[index + marker.len()..].find(['=', ':']) else {
                continue;
            };
            let value_start = index + marker.len() + offset + 1;
            let value = text[value_start..].trim_start();
            let Some(quote) = value.chars().next() else {
                continue;
            };
            if (quote == '"' || quote == '\'') && value[quote.len_utf8()..].contains(quote) {
                return Some(index);
            }
        }
    }
    None
}

fn strip_comments(code: &str, language: Language) -> Vec<String> {
    let mut inside_block = false;
    code.lines()
        .map(|line| {
            let chars: Vec<char> = line.chars().collect();
            let mut output = String::with_capacity(line.len());
            let mut index = 0;
            let mut quote = None;
            let mut escaped = false;

            while index < chars.len() {
                let current = chars[index];
                let next = chars.get(index + 1).copied();
                if inside_block {
                    if current == '*' && next == Some('/') {
                        inside_block = false;
                        index += 2;
                    } else {
                        index += 1;
                    }
                    continue;
                }

                if let Some(quote_char) = quote {
                    output.push(current);
                    if escaped {
                        escaped = false;
                    } else if current == '\\' {
                        escaped = true;
                    } else if current == quote_char {
                        quote = None;
                    }
                    index += 1;
                    continue;
                }

                if current == '"' || current == '\'' || current == '`' {
                    quote = Some(current);
                    output.push(current);
                    index += 1;
                    continue;
                }

                if current == '/' && next == Some('*') {
                    inside_block = true;
                    index += 2;
                    continue;
                }
                if current == '/' && next == Some('/') {
                    break;
                }
                if current == '#' && language == Language::Python {
                    break;
                }

                output.push(current);
                index += 1;
            }

            output.trim().to_owned()
        })
        .collect()
}

fn is_test_file(file_name: &str) -> bool {
    let lower = file_name.to_lowercase();
    lower.split(['/', '\\']).any(|segment| {
        matches!(
            segment,
            "test" | "tests" | "__tests__" | "fixture" | "fixtures" | "snapshot" | "snapshots"
        )
    }) || lower.contains(".test.")
        || lower.contains(".spec.")
        || lower.contains(".fixture.")
        || lower.ends_with("_test.rs")
        || lower.starts_with("test_")
        || lower.ends_with(".snap")
        || lower.ends_with(".lock")
        || lower.ends_with("package-lock.json")
        || lower.ends_with("pnpm-lock.yaml")
        || matches!(lower.as_str(), "yarn.lock" | "cargo.lock")
}

#[derive(Debug)]
struct SourceLine {
    text: String,
    file_name: String,
    line_number: usize,
    added: bool,
}

fn source_lines(code: &str, fallback_file_name: &str) -> Vec<SourceLine> {
    if !code.lines().any(|line| line.starts_with("diff --git ")) {
        return code
            .lines()
            .enumerate()
            .map(|(index, line)| SourceLine {
                text: line.to_owned(),
                file_name: fallback_file_name.to_owned(),
                line_number: index + 1,
                added: true,
            })
            .collect();
    }

    let mut result = Vec::new();
    let mut file_name = fallback_file_name.to_owned();
    let mut new_line_number = 0usize;
    let mut in_hunk = false;

    for line in code.lines() {
        if line.starts_with("diff --git ") {
            in_hunk = false;
        } else if let Some(path) = line.strip_prefix("+++ b/") {
            file_name = path.trim_matches('"').to_owned();
        } else if line.starts_with("@@") {
            let new_range = line
                .split_once(" +")
                .and_then(|(_, range)| range.split([' ', ',']).next())
                .and_then(|start| start.parse::<usize>().ok());
            new_line_number = new_range.unwrap_or(1);
            in_hunk = true;
        } else if in_hunk {
            if let Some(text) = line.strip_prefix('+') {
                if !line.starts_with("+++") {
                    result.push(SourceLine {
                        text: text.to_owned(),
                        file_name: file_name.clone(),
                        line_number: new_line_number,
                        added: true,
                    });
                    new_line_number += 1;
                }
            } else if let Some(text) = line.strip_prefix(' ') {
                result.push(SourceLine {
                    text: text.to_owned(),
                    file_name: file_name.clone(),
                    line_number: new_line_number,
                    added: false,
                });
                new_line_number += 1;
            } else if !line.starts_with('-') && !line.starts_with('\\') {
                in_hunk = false;
            }
        }
    }
    result
}

fn is_function_signature(line: &str, language: Language) -> bool {
    let line = line.trim();
    match language {
        Language::JavaScript | Language::TypeScript => {
            line.contains("function ")
                || (line.contains("=>") && line.contains('='))
                || (line.starts_with("async ") && line.contains('('))
        }
        Language::Rust => line.contains("fn ") && line.contains('('),
        Language::Python => line.starts_with("def ") || line.starts_with("async def "),
        Language::Go => line.starts_with("func "),
        Language::Java | Language::CSharp | Language::C | Language::Cpp => {
            line.contains('(')
                && line.contains(')')
                && !line.starts_with("if ")
                && !line.starts_with("for ")
                && !line.starts_with("while ")
                && !line.starts_with("catch ")
                && !line.starts_with("return ")
        }
    }
}

fn rust_test_scope_flags(lines: &[String]) -> Vec<bool> {
    let mut flags = Vec::with_capacity(lines.len());
    let mut brace_depth = 0usize;
    let mut test_scope_depth = None;
    let mut pending_test_attribute = false;

    for line in lines {
        let trimmed = line.trim();
        if trimmed.contains("#[test]") || trimmed.contains("#[cfg(test)]") {
            pending_test_attribute = true;
        }
        flags.push(pending_test_attribute || test_scope_depth.is_some());

        let opening = line.matches('{').count();
        let closing = line.matches('}').count();
        brace_depth = brace_depth.saturating_add(opening).saturating_sub(closing);

        if pending_test_attribute && opening > closing {
            test_scope_depth = Some(brace_depth);
            pending_test_attribute = false;
        }
        if test_scope_depth.is_some_and(|depth| brace_depth < depth) {
            test_scope_depth = None;
        }
    }

    flags
}

fn mismatch(code: &str, selected: Language) -> Option<(usize, String)> {
    let first = code
        .lines()
        .enumerate()
        .find(|(_, line)| syntax_mismatches(line, selected));
    first.map(|(index, _)| {
        (
            index + 1,
            format!(
                "Code appears inconsistent with selected {} language or file extension",
                selected.name()
            ),
        )
    })
}

fn syntax_mismatches(line: &str, selected: Language) -> bool {
    let line = line.trim();
    let javascript = line.starts_with("const ")
        || line.starts_with("async function ")
        || line.starts_with("export default ");
    let rust = line.starts_with("fn ")
        || line.starts_with("let mut ")
        || line.starts_with("use std::")
        || line.starts_with("impl ");
    let python = line.starts_with("def ")
        || line.starts_with("elif ")
        || line.starts_with("from ") && line.contains(" import ");
    let go = line.starts_with("package ") || line.starts_with("func ");
    let java = line.contains("System.out.println");
    let csharp = line.starts_with("namespace ") || line.contains("Console.WriteLine");
    let c = line.starts_with("#include ") || line.starts_with("int main(");
    let cpp = line.contains("std::") || line.contains("cout <<") || line.starts_with("new ");

    match selected {
        Language::Rust => javascript || python || go || java || csharp || c || cpp,
        Language::JavaScript | Language::TypeScript => {
            rust || python || go || java || csharp || c || cpp
        }
        Language::Python => javascript || rust || go || java || csharp || c || cpp,
        Language::Go => javascript || rust || python || java || csharp || c || cpp,
        Language::Java => rust || python || go || csharp || c || cpp,
        Language::CSharp => rust || python || go || java || c || cpp,
        Language::C => javascript || rust || python || go || java || csharp || cpp,
        Language::Cpp => javascript || rust || python || go || java || csharp || (c && !cpp),
    }
}

fn check_pattern(
    findings: &mut Vec<Finding>,
    line_no: usize,
    line: &str,
    pattern: &Regex,
    rule: &str,
    severity: &str,
    message: &str,
) {
    if let Some(found) = pattern.find(line) {
        add_finding(
            findings,
            rule,
            severity,
            message,
            line_no,
            line,
            Some(found.start() + 1),
        );
    }
}

fn analyze(input: AuditInput, elapsed_start: Instant) -> AnalysisReport {
    let language = Language::parse(&input.language, &input.file_name);
    let source_lines = source_lines(&input.code, &input.file_name);
    let raw_lines: Vec<&str> = source_lines.iter().map(|line| line.text.as_str()).collect();
    let source_text = raw_lines.join("\n");
    let code_lines = strip_comments(&source_text, language);
    let rust_test_flags = rust_test_scope_flags(&code_lines);
    let mut findings = Vec::new();
    let mut score = 1u32;

    let added_indices: Vec<usize> = source_lines
        .iter()
        .enumerate()
        .filter_map(|(index, line)| line.added.then_some(index))
        .collect();
    let added_code = added_indices
        .iter()
        .filter_map(|index| code_lines.get(*index))
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    if let Some((added_line, message)) = mismatch(&added_code, language) {
        let source_index = added_indices
            .get(added_line.saturating_sub(1))
            .copied()
            .unwrap_or(0);
        let line_no = source_lines
            .get(source_index)
            .map_or(1, |line| line.line_number);
        add_finding(
            &mut findings,
            "language-mismatch",
            "high",
            &message,
            line_no,
            raw_lines.get(source_index).copied().unwrap_or(""),
            None,
        );
    }

    let extension = input
        .file_name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_lowercase());
    if let Some(extension) = extension {
        if !language.extensions().contains(&extension.as_str()) {
            add_finding(
                &mut findings,
                "language-mismatch",
                "high",
                &format!(
                    "File extension .{extension} does not match selected {} language",
                    language.name()
                ),
                1,
                raw_lines.first().copied().unwrap_or(""),
                None,
            );
        }
    }

    let mut loop_depth = 0usize;
    for (index, line) in code_lines.iter().enumerate() {
        let Some(source_line) = source_lines.get(index) else {
            continue;
        };
        let line_no = source_line.line_number;
        let raw = raw_lines.get(index).copied().unwrap_or("");
        let is_added = source_line.added;
        let in_test_code = is_test_file(&source_line.file_name)
            || rust_test_flags.get(index).copied().unwrap_or(false);
        if is_added {
            if let Some(secret) = find_secret(line) {
                add_finding(
                    &mut findings,
                    "hardcoded-secret",
                    "critical",
                    "Potential hardcoded credential or API secret",
                    line_no,
                    raw,
                    Some(secret + 1),
                );
            }
        }

        match language {
            Language::JavaScript | Language::TypeScript => {
                if is_added && (line.contains("eval(") || line.contains("eval (")) {
                    add_finding(
                        &mut findings,
                        "dynamic-eval",
                        "high",
                        "Dynamic eval execution can run untrusted code",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && language == Language::TypeScript && TS_ANY.is_match(line) {
                    add_finding(
                        &mut findings,
                        "typescript-any",
                        "medium",
                        "The 'any' type disables useful compile-time checks",
                        line_no,
                        raw,
                        None,
                    );
                }
                if LOOP_KEYWORD.is_match(line) {
                    loop_depth += 1;
                }
                if is_added && loop_depth > 0 && line.contains("await ") {
                    add_finding(
                        &mut findings,
                        "n-plus-one-await",
                        "high",
                        "Await inside a loop serializes work and may cause N+1 latency",
                        line_no,
                        raw,
                        None,
                    );
                }
                loop_depth = loop_depth.saturating_sub(line.matches('}').count());
            }
            Language::Rust => {
                if is_added && !in_test_code && line.contains(".unwrap()") {
                    add_finding(
                        &mut findings,
                        "rust-unwrap",
                        "medium",
                        "unwrap() can panic on production input; handle the error explicitly",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && !in_test_code && line.contains(".expect(") {
                    add_finding(
                        &mut findings,
                        "rust-expect",
                        "medium",
                        "expect() can panic on production input; validate or propagate the error",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && line.contains("unsafe {") {
                    add_finding(
                        &mut findings,
                        "rust-unsafe",
                        "high",
                        "Unsafe block requires careful memory-safety review",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && loop_depth > 0 && line.contains(".clone()") {
                    add_finding(
                        &mut findings,
                        "rust-clone-in-loop",
                        "medium",
                        "Cloning inside a loop may cause avoidable allocations",
                        line_no,
                        raw,
                        None,
                    );
                }
                if line.starts_with("for ")
                    || line.starts_with("while ")
                    || line.starts_with("loop {")
                {
                    loop_depth += 1;
                }
                loop_depth = loop_depth.saturating_sub(line.matches('}').count());
            }
            Language::Python => {
                if is_added && PY_EVAL.is_match(line) {
                    add_finding(
                        &mut findings,
                        "python-dynamic-exec",
                        "high",
                        "eval/exec can execute untrusted Python code",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && line.contains("pickle.loads(") {
                    add_finding(
                        &mut findings,
                        "python-unsafe-pickle",
                        "critical",
                        "Unpickling untrusted data can execute arbitrary code",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && PY_BARE_EXCEPT.is_match(line) {
                    add_finding(
                        &mut findings,
                        "python-bare-except",
                        "medium",
                        "Bare except catches system-level exceptions and hides failures",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && line.contains("subprocess.") && line.contains("shell=True") {
                    add_finding(
                        &mut findings,
                        "python-shell-injection",
                        "high",
                        "subprocess with shell=True can enable command injection",
                        line_no,
                        raw,
                        None,
                    );
                }
            }
            Language::Go => {
                if is_added {
                    check_pattern(
                        &mut findings,
                        line_no,
                        raw,
                        &GO_IGNORED_ASSIGNMENT,
                        "go-ignored-error",
                        "medium",
                        "Ignored assignment may discard an error result",
                    );
                }
                if is_added
                    && line.contains("fmt.Sprintf")
                    && (line.to_lowercase().contains("select ")
                        || line.to_lowercase().contains("insert ")
                        || line.to_lowercase().contains("update "))
                {
                    add_finding(&mut findings, "go-sql-format", "high", "Formatting SQL with user input risks SQL injection; use parameterized queries", line_no, raw, None);
                }
                if is_added && line.starts_with("go ") {
                    let scope = code_lines[index..]
                        .iter()
                        .take(12)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !scope.contains("context.") && !scope.contains("ctx.Done()") {
                        add_finding(
                            &mut findings,
                            "go-goroutine-lifecycle",
                            "medium",
                            "Goroutine scope has no apparent context cancellation",
                            line_no,
                            raw,
                            None,
                        );
                    }
                }
            }
            Language::Java | Language::CSharp => {
                let lower = line.to_lowercase();
                if is_added
                    && (lower.contains("select ")
                        || lower.contains("insert ")
                        || lower.contains("update ")
                        || lower.contains("delete "))
                    && (line.contains(" + ") || line.contains("$\""))
                {
                    add_finding(
                        &mut findings,
                        "sql-string-concatenation",
                        "high",
                        "SQL assembled by string concatenation/interpolation risks injection",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added
                    && (EMPTY_CATCH.is_match(line)
                        || (line.contains("catch") && line.ends_with("{}")))
                {
                    add_finding(
                        &mut findings,
                        "empty-catch",
                        "medium",
                        "Empty catch block silently discards exceptions",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added
                    && !in_test_code
                    && ((language == Language::Java && line.contains("System.out.println"))
                        || (language == Language::CSharp && line.contains("Console.WriteLine")))
                {
                    add_finding(
                        &mut findings,
                        "console-output",
                        "low",
                        "Console output may leak information or bypass production logging",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added && line.contains("connectionString") && find_secret(line).is_some() {
                    add_finding(
                        &mut findings,
                        "hardcoded-connection-string",
                        "critical",
                        "Connection string contains a hardcoded secret",
                        line_no,
                        raw,
                        None,
                    );
                }
            }
            Language::C | Language::Cpp => {
                if is_added {
                    check_pattern(
                        &mut findings,
                        line_no,
                        raw,
                        &UNSAFE_MEMORY_API,
                        "unsafe-memory-api",
                        "high",
                        "Unsafe memory API can cause buffer overflows",
                    );
                }
                if is_added && line.contains("malloc(") && !added_code.contains("free(") {
                    add_finding(
                        &mut findings,
                        "unreleased-allocation",
                        "medium",
                        "malloc allocation has no apparent free in this file",
                        line_no,
                        raw,
                        None,
                    );
                }
                if is_added
                    && language == Language::Cpp
                    && CPP_RAW_NEW.is_match(line)
                    && !added_code.contains("delete ")
                    && !added_code.contains("unique_ptr")
                    && !added_code.contains("shared_ptr")
                {
                    add_finding(
                        &mut findings,
                        "raw-new",
                        "medium",
                        "Raw new without an apparent matching delete risks a memory leak",
                        line_no,
                        raw,
                        None,
                    );
                }
            }
        }
    }

    if language == Language::JavaScript || language == Language::TypeScript {
        let joined = added_indices
            .iter()
            .filter_map(|index| code_lines.get(*index))
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        for (index, source_line) in source_lines.iter().enumerate() {
            if !source_line.added {
                continue;
            }
            let raw = raw_lines.get(index).copied().unwrap_or("");
            for capture in JS_DECLARATION.captures_iter(raw) {
                let Some(name_match) = capture.get(1) else {
                    continue;
                };
                let name = name_match.as_str();
                let pattern = Regex::new(&format!(r#"\b{}\b"#, regex::escape(name))).unwrap();
                if pattern.find_iter(&joined).count() <= 1 {
                    add_finding(
                        &mut findings,
                        "unused-variable",
                        "low",
                        &format!("Variable '{name}' appears unused"),
                        source_line.line_number,
                        raw,
                        Some(name_match.start() + 1),
                    );
                }
            }
        }
    }

    let mut selected = BTreeSet::new();
    let test_secret_lines: BTreeSet<usize> = source_lines
        .iter()
        .enumerate()
        .filter_map(|(index, source_line)| {
            (source_line.added
                && is_test_file(&source_line.file_name)
                && code_lines
                    .get(index)
                    .is_some_and(|line| find_secret(line).is_some()))
            .then_some(index)
        })
        .collect();
    if !test_secret_lines.is_empty() {
        selected.extend(test_secret_lines);
    } else if !findings.is_empty() {
        for (index, source_line) in source_lines.iter().enumerate() {
            if source_line.added
                && findings.iter().any(|finding| {
                    finding.severity != "low" && finding.line == source_line.line_number
                })
                && !is_test_file(&source_line.file_name)
            {
                selected.insert(index);
            }
        }
        let finding_indices: Vec<usize> = selected.iter().copied().collect();
        for finding_index in finding_indices {
            let Some(finding_line) = source_lines.get(finding_index) else {
                continue;
            };
            if let Some(signature_index) = (0..finding_index).rev().take(40).find(|index| {
                source_lines.get(*index).is_some_and(|line| {
                    line.file_name == finding_line.file_name && !is_test_file(&line.file_name)
                }) && code_lines
                    .get(*index)
                    .is_some_and(|line| !line.is_empty() && is_function_signature(line, language))
            }) {
                selected.insert(signature_index);
            }
        }
    } else if source_lines
        .iter()
        .any(|line| line.added && !is_test_file(&line.file_name))
    {
        for (index, source_line) in source_lines.iter().enumerate() {
            if !is_test_file(&source_line.file_name)
                && code_lines
                    .get(index)
                    .is_some_and(|line| !line.is_empty() && is_function_signature(line, language))
            {
                selected.insert(index);
            }
        }
        if selected.is_empty() {
            selected.extend(
                source_lines
                    .iter()
                    .enumerate()
                    .filter_map(|(index, source_line)| {
                        (source_line.added
                            && !is_test_file(&source_line.file_name)
                            && code_lines.get(index).is_some_and(|line| {
                                !line.is_empty() && !is_boilerplate_import(line)
                            }))
                        .then_some(index)
                    })
                    .take(20),
            );
        }
    }

    let context = selected
        .into_iter()
        .filter_map(|index| {
            let line = code_lines.get(index)?;
            let source_line = source_lines.get(index)?;
            (!line.is_empty() && !is_boilerplate_import(line)).then(|| {
                format!(
                    "{}:{} {}",
                    source_line.file_name, source_line.line_number, line
                )
            })
        })
        .take(20)
        .collect::<Vec<_>>()
        .join("\n");

    let requires_llm = findings.is_empty() && !context.is_empty();

    for finding in &findings {
        score = score.saturating_add(match finding.severity.as_str() {
            "critical" => 5,
            "high" => 3,
            "medium" => 2,
            _ => 1,
        });
    }

    AnalysisReport {
        findings,
        complexity_score: score,
        execution_time_ms: elapsed_start.elapsed().as_secs_f64() * 1000.0,
        lines_analyzed: source_lines.iter().filter(|line| line.added).count(),
        language: language.name().to_owned(),
        file_name: input.file_name,
        optimized_context: context,
        requires_llm,
    }
}

fn is_boilerplate_import(line: &str) -> bool {
    line.starts_with("import ")
        || line.starts_with("import\t")
        || line.starts_with("use ")
        || line.starts_with("#include ")
        || line.starts_with("package ")
        || line.starts_with("using ")
        || line.starts_with("from ")
}

fn main() {
    let started = Instant::now();
    let mut stdin = String::new();
    if let Err(error) = io::stdin().read_to_string(&mut stdin) {
        eprintln!("Failed to read stdin: {error}");
        std::process::exit(1);
    }

    let input = match serde_json::from_str::<AuditInput>(&stdin) {
        Ok(input) => input,
        Err(_) => AuditInput {
            code: stdin,
            language: String::new(),
            file_name: String::new(),
        },
    };
    let report = analyze(input, started);
    if let Err(error) = serde_json::to_writer(io::stdout(), &report) {
        eprintln!("Failed to write analyzer report: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(language: &str, file_name: &str, code: &str) -> AnalysisReport {
        analyze(
            AuditInput {
                code: code.to_owned(),
                language: language.to_owned(),
                file_name: file_name.to_owned(),
            },
            Instant::now(),
        )
    }

    #[test]
    fn detects_javascript_secret_and_eval() {
        let report = run(
            "js",
            "x.js",
            r#"const API_KEY = "sk-1234567890"; eval(input);"#,
        );
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "hardcoded-secret"));
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "dynamic-eval"));
    }

    #[test]
    fn detects_secrets_after_unicode_and_skips_malformed_markers() {
        assert!(find_secret("✨ token: sk-1234567890").is_some());
        assert!(find_secret("API_KEY without separator; password='secret'").is_some());
    }

    #[test]
    fn detects_rust_hazards_and_language_mismatch() {
        let report = run("rs", "main.rs", "const thing = 1;\nlet value = thing;");
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "language-mismatch"));
    }

    #[test]
    fn detects_python_unsafe_load() {
        let report = run("py", "app.py", "data = pickle.loads(payload)");
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "python-unsafe-pickle"));
    }

    #[test]
    fn detects_cpp_unsafe_memory() {
        let report = run("cpp", "memory.cpp", "strcpy(dst, src);");
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "unsafe-memory-api"));
    }

    #[test]
    fn keeps_enclosing_function_context_for_static_fixes() {
        let report = run(
            "c",
            "src/memory.c",
            "#include <string.h>\n\nvoid copy_name(char *destination, const char *name) {\n    strcpy(destination, name);\n}",
        );

        assert!(!report.requires_llm);
        assert!(report
            .optimized_context
            .contains("void copy_name(char *destination, const char *name)"));
        assert!(report
            .optimized_context
            .contains("strcpy(destination, name);"));
    }

    #[test]
    fn detects_rust_panic_and_clone_patterns() {
        let report = run(
            "rust",
            "src/main.rs",
            "for item in items {\n    println!(\"{}\", item.clone());\n}\nlet first = items.first().unwrap();",
        );
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "rust-unwrap"));
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "rust-clone-in-loop"));
    }

    #[test]
    fn ignores_rust_unwrap_inside_test_files_and_test_functions() {
        let test_file = run(
            "rust",
            "tests/integration.rs",
            "fn test_result() { let value = None::<u8>.unwrap(); }",
        );
        assert!(!test_file
            .findings
            .iter()
            .any(|item| item.rule == "rust-unwrap"));

        let mixed_file = run(
            "rust",
            "src/lib.rs",
            "#[test]\nfn test_result() {\n let value = None::<u8>.unwrap();\n}\nfn production() {\n let value = None::<u8>.unwrap();\n}",
        );
        assert_eq!(
            mixed_file
                .findings
                .iter()
                .filter(|item| item.rule == "rust-unwrap")
                .count(),
            1
        );
        assert_eq!(
            mixed_file
                .findings
                .iter()
                .find(|item| item.rule == "rust-unwrap")
                .map(|item| item.line),
            Some(6)
        );
    }

    #[test]
    fn ignores_console_output_in_test_files_but_reports_production_code() {
        let test_file = run(
            "java",
            "src/test/java/UserServiceTest.java",
            "class UserServiceTest { void test() { System.out.println(\"test\"); } }",
        );
        assert!(!test_file
            .findings
            .iter()
            .any(|item| item.rule == "console-output"));

        let production_file = run(
            "java",
            "src/main/java/UserService.java",
            "class UserService { void save() { System.out.println(\"saved\"); } }",
        );
        assert!(production_file
            .findings
            .iter()
            .any(|item| item.rule == "console-output"));
    }

    #[test]
    fn detects_go_ignored_error_and_sql_format() {
        let report = run(
            "go",
            "cmd/server.go",
            "_ = db.Query(fmt.Sprintf(\"SELECT * FROM users WHERE id=%s\", id))",
        );
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "go-ignored-error"));
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "go-sql-format"));
    }

    #[test]
    fn detects_java_injection_and_empty_catch() {
        let report = run(
            "java",
            "UserService.java",
            "String sql = \"SELECT * FROM users WHERE id=\" + id;\ncatch (Exception ex) {}",
        );
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "sql-string-concatenation"));
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "empty-catch"));
    }

    #[test]
    fn detects_csharp_console_output() {
        let report = run(
            "csharp",
            "UserController.cs",
            "Console.WriteLine(connectionString);",
        );
        assert!(report
            .findings
            .iter()
            .any(|item| item.rule == "console-output"));
    }

    #[test]
    fn output_context_drops_comments_and_imports() {
        let report = run(
            "ts",
            "a.ts",
            "// heading\nimport { x } from 'x';\nconst value: any = input;",
        );
        assert!(!report.optimized_context.contains("heading"));
        assert!(!report.optimized_context.contains("import"));
        assert!(!report.requires_llm);
    }

    #[test]
    fn clean_code_keeps_semantic_review_enabled() {
        let report = run(
            "typescript",
            "src/format.ts",
            "export function formatLabel(name: string) {\n    return `Hi ${name}`;\n}",
        );
        assert!(report.findings.is_empty());
        assert!(report.requires_llm);
    }

    #[test]
    fn diff_context_contains_only_added_signatures_and_omits_patch_noise() {
        let diff = concat!(
            "diff --git a/src/service.ts b/src/service.ts\n",
            "index 123..456 100644\n",
            "--- a/src/service.ts\n",
            "+++ b/src/service.ts\n",
            "@@ -1,4 +1,5 @@\n",
            " import { db } from './db';\n",
            " const unchanged = true;\n",
            "-export function oldName() { return false; }\n",
            "+export function newName() {\n",
            "+  return true;\n",
            " }\n",
        );
        let report = run("typescript", "src/service.ts", diff);
        assert!(report.requires_llm);
        assert!(report
            .optimized_context
            .contains("export function newName()"));
        assert!(!report.optimized_context.contains("diff --git"));
        assert!(!report.optimized_context.contains("index "));
        assert!(!report.optimized_context.contains("oldName"));
        assert!(!report.optimized_context.contains("unchanged"));
        assert!(!report.optimized_context.contains("import "));
        assert!(!report.optimized_context.contains("return true"));
    }

    #[test]
    fn diff_static_findings_only_scan_added_lines_and_use_new_file_line_numbers() {
        let diff = concat!(
            "diff --git a/src/service.ts b/src/service.ts\n",
            "--- a/src/service.ts\n",
            "+++ b/src/service.ts\n",
            "@@ -1,3 +1,4 @@\n",
            " const API_KEY = 'sk-old-12345678';\n",
            "-eval(oldInput);\n",
            "+export function load() {\n",
            "+  eval(newInput);\n",
            " }\n",
        );
        let report = run("typescript", "src/service.ts", diff);
        let eval = report
            .findings
            .iter()
            .find(|finding| finding.rule == "dynamic-eval")
            .expect("added eval should be reported");
        assert_eq!(eval.line, 3);
        assert!(!report
            .findings
            .iter()
            .any(|finding| finding.rule == "hardcoded-secret"));
    }

    #[test]
    fn excludes_test_and_lock_context_except_for_test_secrets() {
        let clean_test = run(
            "typescript",
            "src/__tests__/service.test.ts",
            "export function testService() {\n return true;\n}",
        );
        assert!(clean_test.optimized_context.is_empty());
        assert!(!clean_test.requires_llm);

        let secret_test = run(
            "typescript",
            "src/__tests__/service.test.ts",
            "const API_KEY = 'sk-test-12345678';\nexport function testService() {}",
        );
        assert!(secret_test.optimized_context.contains("sk-test-12345678"));
        assert!(!secret_test.optimized_context.contains("testService"));

        let lock = run(
            "typescript",
            "package-lock.json",
            "export function leaked() {}",
        );
        assert!(lock.optimized_context.is_empty());
        assert!(!lock.requires_llm);
    }

    #[test]
    fn caps_clean_signature_summary_at_twenty_lines() {
        let code = (0..30)
            .map(|index| format!("export function handler{index}() {{}}"))
            .collect::<Vec<_>>()
            .join("\n");
        let report = run("typescript", "src/handlers.ts", &code);
        assert_eq!(report.optimized_context.lines().count(), 20);
    }
}
