use regex::Regex;
use serde::Serialize;
use std::io::{self, Read};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

static SECRET_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)(?:sk-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|secret[_-]?key)\s*[=:]\s*[\"'][^\"']+[\"'])"#,
    )
    .unwrap()
});

static DECLARED_VAR_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?m)\b(?:let|var|const)\s+(?:mut\s+)?([A-Za-z_$][A-Za-z0-9_$]*)"#).unwrap()
});

#[derive(Debug, Serialize)]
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
}

fn finding(
    rule: &str,
    severity: &str,
    message: &str,
    line: usize,
    column: usize,
    snippet: &str,
) -> Finding {
    Finding {
        rule: rule.to_owned(),
        severity: severity.to_owned(),
        message: message.to_owned(),
        line,
        column,
        snippet: snippet.trim().to_owned(),
    }
}

fn rust_loop_depth(line: &str) -> i32 {
    let trimmed = line.trim_start();
    let mut depth = 0;

    if trimmed.starts_with("for ") || trimmed.starts_with("while ") {
        depth += 1;
    }

    depth
}

fn analyze(code: &str) -> AnalysisReport {
    let mut findings = Vec::new();
    let lines: Vec<&str> = code.lines().collect();
    let mut complexity_score = 1u32;
    let mut loop_depth = 0i32;
    let mut brace_depth = 0i32;

    let unsafe_markers = [
        "eval(",
        "new Function(",
        "exec(",
        "innerHTML",
        "unsafe {",
        "unsafe(",
    ];

    for (line_index, raw_line) in lines.iter().enumerate() {
        let line_number = line_index + 1;
        let line = raw_line.trim();

        if let Some(m) = SECRET_PATTERN.find(line) {
            findings.push(finding(
                "hardcoded-secret",
                "critical",
                "Potential hardcoded API key or secret detected",
                line_number,
                raw_line.find(m.as_str()).unwrap_or(0) + 1,
                raw_line,
            ));
            complexity_score = complexity_score.saturating_add(5);
        }

        for marker in unsafe_markers {
            if line.to_lowercase().contains(&marker.to_lowercase()) {
                findings.push(finding(
                    "unsafe-pattern",
                    "high",
                    "Potential unsafe or dynamically executed code",
                    line_number,
                    raw_line
                        .to_lowercase()
                        .find(&marker.to_lowercase())
                        .unwrap_or(0)
                        + 1,
                    raw_line,
                ));
                complexity_score = complexity_score.saturating_add(3);
                break;
            }
        }

        let opens = line.matches('{').count() as i32;
        let closes = line.matches('}').count() as i32;
        let starts_loop = rust_loop_depth(line) > 0;

        if starts_loop {
            loop_depth += 1;
            if loop_depth >= 2 {
                findings.push(finding(
                    "nested-loop",
                    "medium",
                    "Nested loop detected; review for quadratic or higher complexity",
                    line_number,
                    raw_line.find(|ch: char| !ch.is_whitespace()).unwrap_or(0) + 1,
                    raw_line,
                ));
                complexity_score = complexity_score.saturating_add(4);
            } else {
                complexity_score = complexity_score.saturating_add(1);
            }
        }

        brace_depth += opens - closes;
        if loop_depth > 0 && closes > 0 {
            loop_depth = (loop_depth - closes).max(0);
        }
        if brace_depth < 0 {
            brace_depth = 0;
        }
    }

    for (line_index, raw_line) in lines.iter().enumerate() {
        let line_number = line_index + 1;

        for capture in DECLARED_VAR_PATTERN.captures_iter(raw_line) {
            let name = capture.get(1).map(|m| m.as_str()).unwrap_or("");
            if name.is_empty() || name.starts_with('_') {
                continue;
            }

            let mut used_elsewhere = false;
            let usage = Regex::new(&format!(r"\b{}\b", regex::escape(name))).unwrap();

            for (usage_index, usage_line) in lines.iter().enumerate() {
                if usage_index == line_index {
                    continue;
                }
                if usage.is_match(usage_line) {
                    used_elsewhere = true;
                    break;
                }
            }

            if !used_elsewhere {
                let column = raw_line.find(name).unwrap_or(0) + 1;
                findings.push(finding(
                    "unused-variable",
                    "low",
                    &format!("Variable '{name}' appears unused"),
                    line_number,
                    column,
                    raw_line,
                ));
                complexity_score = complexity_score.saturating_add(1);
            }
        }
    }

    AnalysisReport {
        findings,
        complexity_score,
        execution_time_ms: 0.0,
        lines_analyzed: lines.len(),
    }
}

fn duration_ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn main() {
    let started = Instant::now();
    let mut code = String::new();

    if let Err(error) = io::stdin().read_to_string(&mut code) {
        eprintln!("Failed to read code from stdin: {error}");
        std::process::exit(1);
    }

    let mut report = analyze(&code);
    report.execution_time_ms = duration_ms(started.elapsed());

    if let Err(error) = serde_json::to_writer(io::stdout(), &report) {
        eprintln!("Failed to serialize report: {error}");
        std::process::exit(1);
    }
}
