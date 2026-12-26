"use client";

import {
  Activity,
  ArrowUpRight,
  BrainCircuit,
  Check,
  ChevronDown,
  CircleDot,
  Clock3,
  Code2,
  Copy,
  Cpu,
  FileUp,
  FileCode2,
  GitBranch,
  LoaderCircle,
  Play,
  X,
  ShieldAlert,
  Sparkles,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Language =
  | "typescript"
  | "javascript"
  | "rust"
  | "python"
  | "go"
  | "java"
  | "c"
  | "cpp"
  | "csharp";
type JobStatus = "waiting" | "active" | "completed" | "failed";
type AuditMode = "code" | "github";
type AiProvider = "openai" | "groq" | "openrouter" | "ollama";

interface AiSettings {
  provider: AiProvider;
  model: string;
  apiKey: string;
}

const aiSettingsStorageKey = "polypulse.aiSettings.v1";
const aiModelOptions: Record<AiProvider, Array<{ value: string; label: string }>> = {
  openai: [{ value: "gpt-4o-mini", label: "GPT-4o mini" }],
  groq: [{ value: "llama-3.3-70b-versatile", label: "Llama 3.3 70B (Groq)" }],
  openrouter: [
    {
      value: "meta-llama/llama-3.3-70b-instruct:free",
      label: "Llama 3.3 70B · Free (OpenRouter)",
    },
  ],
  ollama: [{ value: "qwen2.5-coder:7b", label: "Qwen 2.5 Coder 7B" }],
};

function isAiProvider(value: unknown): value is AiProvider {
  return value === "openai" || value === "groq" || value === "openrouter" || value === "ollama";
}

interface RustFinding {
  rule: string;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  line: number;
  column: number;
  snippet: string;
  fileName?: string;
}

interface RustReport {
  findings: RustFinding[];
  complexityScore: number;
  executionTimeMs: number;
  linesAnalyzed: number;
  fileName: string;
  fileNames?: string[];
  optimizedContext: string;
  requiresLlm: boolean;
}

interface AiFinding {
  severity: "low" | "medium" | "high" | "critical";
  title: string;
  detail: string;
  line?: number;
  column?: number;
  rule?: string;
  fileName?: string;
  autoFix?: string;
}

interface AiReview {
  summary: string;
  findings: AiFinding[];
  autoFix: string;
  suggestedAutoFix?: string;
  mock: boolean;
  tokensSaved?: number;
  llmReviewDurationMs: number;
}

interface AuditBenchmark {
  standardToolTokens: number;
  polypulseTokens: number;
  tokensSaved: number;
  reductionPercent: number;
  estimatedUsdSavedPer1kRuns: number;
}

interface AuditResult {
  rust?: RustReport;
  ai?: AiReview;
  benchmark?: AuditBenchmark;
}

interface AuditState {
  jobId: string;
  status: JobStatus;
  progress?: number | { phase?: string; progress?: number };
  attemptsMade?: number;
  failedReason?: string;
  result?: AuditResult;
  rust?: RustReport;
  ai?: AiReview;
  benchmark?: AuditBenchmark;
}

function normalizeAuditState(state: AuditState): AuditState {
  return {
    ...state,
    rust: state.rust ?? state.result?.rust,
    ai: state.ai ?? state.result?.ai,
    benchmark: state.benchmark ?? state.result?.benchmark,
  };
}

interface Sample {
  id: string;
  title: string;
  fileName: string;
  language: Language;
  code: string;
}

interface FindingPanelItem {
  rule: string;
  severity: RustFinding["severity"];
  title: string;
  detail: string;
  fileName?: string;
  line?: number;
  column?: number;
  snippet?: string;
  autoFix?: string;
}

const samples: Sample[] = [
  {
    id: "secret-n-plus-one",
    title: "Sample 1: Hardcoded Secret + N+1 Query",
    fileName: "src/users.ts",
    language: "typescript",
    code: `const API_KEY = "sk-demo-key-12345678";

async function listUsers(db: Database, ids: string[]) {
  const users = [];
  for (const id of ids) {
    const user = await db.user.findUnique({ where: { id } });
    users.push(user);
  }
  return users;
}`,
  },
  {
    id: "javascript",
    title: "JavaScript · eval and secret",
    fileName: "src/service.js",
    language: "javascript",
    code: `const API_KEY = "sk-demo-key-12345678";
function calculate(input) {
  return eval(input);
}`,
  },
  {
    id: "rust",
    title: "Rust · unwrap and clone",
    fileName: "src/main.rs",
    language: "rust",
    code: `fn render(items: Vec<String>) -> String {
    for item in &items {
        println!("{}", item.clone());
    }
    items.first().unwrap().clone()
}`,
  },
  {
    id: "python",
    title: "Python · unsafe pickle",
    fileName: "app/service.py",
    language: "python",
    code: `import pickle
import subprocess

def load_user(payload):
    try:
        return pickle.loads(payload)
    except:
        return None

subprocess.run("echo ready", shell=True)`,
  },
  {
    id: "go",
    title: "Go · ignored error and goroutine",
    fileName: "cmd/server.go",
    language: "go",
    code: `package main

import "fmt"

func start() {
    _ = fmt.Sprintf("SELECT * FROM users WHERE name='%s'", userInput)
    go processRequest()
}`,
  },
  {
    id: "java",
    title: "Java · SQL concatenation",
    fileName: "src/UserService.java",
    language: "java",
    code: `public class UserService {
    void findUser(String name) {
        String sql = "SELECT * FROM users WHERE name = '" + name + "'";
        System.out.println(sql);
        try { execute(sql); } catch (Exception ignored) {}
    }
}`,
  },
  {
    id: "c",
    title: "C · unsafe copy",
    fileName: "src/memory.c",
    language: "c",
    code: `#include <string.h>

void copy_name(char *destination, const char *name) {
    strcpy(destination, name);
}`,
  },
  {
    id: "cpp",
    title: "C++ · raw allocation",
    fileName: "src/memory.cpp",
    language: "cpp",
    code: `#include <cstring>

char *copy_name(const char *name) {
    char *value = new char[128];
    strcpy(value, name);
    return value;
}`,
  },
  {
    id: "csharp",
    title: ".NET C# · empty catch",
    fileName: "Controllers/UserController.cs",
    language: "csharp",
    code: `using System;

public class UserController {
    public void Save(string name) {
        try { Console.WriteLine(name); }
        catch (Exception) {}
    }
}`,
  },
];

const languageExtensions: Record<Language, string> = {
  typescript: "ts",
  javascript: "js",
  rust: "rs",
  python: "py",
  go: "go",
  java: "java",
  c: "c",
  cpp: "cpp",
  csharp: "cs",
};

const supportedExtensions: Record<string, Language> = {
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  cs: "csharp",
};

const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(
  /\/$/,
  "",
);

function getPhase(job: AuditState): string {
  if (job.status === "completed") return "completed";
  if (job.status === "failed") return "failed";
  if (job.status === "waiting") return "queued";
  const progress = typeof job.progress === "object" ? job.progress : undefined;
  return progress?.phase ?? "rust-scan";
}

function formatMs(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toFixed(2)
    : "—";
}

function severityStyle(severity: string): string {
  switch (severity) {
    case "critical":
      return "border-rose-500/30 bg-rose-500/10 text-rose-300";
    case "high":
      return "border-orange-500/30 bg-orange-500/10 text-orange-300";
    case "medium":
      return "border-amber-500/30 bg-amber-500/10 text-amber-300";
    default:
      return "border-zinc-700 bg-zinc-800/60 text-zinc-300";
  }
}

function PanelHeading({
  icon: Icon,
  title,
  detail,
  accent,
}: {
  icon: typeof ShieldAlert;
  title: string;
  detail: string;
  accent: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-zinc-800 px-5 py-4">
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 rounded-md border border-zinc-800 bg-zinc-900 p-2 ${accent}`}>
          <Icon size={16} />
        </div>
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-zinc-100">{title}</h2>
          <p className="mt-1 text-xs text-zinc-500">{detail}</p>
        </div>
      </div>
    </div>
  );
}

function FindingsPanel({
  findings,
  emptyMessage,
}: {
  findings: FindingPanelItem[];
  emptyMessage: string;
}) {
  const [severity, setSeverity] = useState<"all" | RustFinding["severity"]>("all");
  const severities: Array<"all" | RustFinding["severity"]> = [
    "all",
    "critical",
    "high",
    "medium",
    "low",
  ];
  const filtered = severity === "all"
    ? findings
    : findings.filter((finding) => finding.severity === severity);
  const grouped = Array.from(
    filtered.reduce((groups, finding) => {
      const group = groups.get(finding.rule) ?? [];
      group.push(finding);
      groups.set(finding.rule, group);
      return groups;
    }, new Map<string, FindingPanelItem[]>()),
    ([rule, items]) => ({ rule, items }),
  );

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 border-b border-zinc-800 px-4 py-2.5">
        {severities.map((option) => {
          const count = option === "all"
            ? findings.length
            : findings.filter((finding) => finding.severity === option).length;
          return (
            <button
              key={option}
              type="button"
              aria-pressed={severity === option}
              onClick={() => setSeverity(option)}
              className={`rounded-full border px-2.5 py-1 text-[10px] font-medium capitalize transition ${
                severity === option
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                  : "border-zinc-800 bg-zinc-950 text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {option} <span className="mono ml-1 opacity-70">{count}</span>
            </button>
          );
        })}
      </div>
      <div className="scrollbar-thin max-h-[340px] overflow-y-auto p-3">
        {grouped.length === 0 ? (
          <div className="flex min-h-[84px] items-center justify-center rounded-md border border-dashed border-zinc-800 bg-zinc-950/40 px-5 text-center text-xs text-zinc-500">
            {findings.length === 0 ? emptyMessage : "No findings match this severity."}
          </div>
        ) : (
          <div className="space-y-2">
            {grouped.map(({ rule, items }, groupIndex) => (
              <details
                key={rule}
                open={groupIndex === 0}
                className="overflow-hidden rounded-md border border-zinc-800 bg-zinc-950/40"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 text-xs text-zinc-300 marker:hidden">
                  <span className="mono truncate text-[11px]">{rule}</span>
                  <span className="flex shrink-0 items-center gap-2 text-[10px] text-zinc-500">
                    {items.length} {items.length === 1 ? "finding" : "findings"}
                    <ChevronDown size={12} />
                  </span>
                </summary>
                <div className="space-y-2 border-t border-zinc-800 p-2">
                  {items.map((finding, index) => (
                    <article
                      key={`${finding.fileName ?? ""}-${finding.line ?? ""}-${finding.title}-${index}`}
                      className="rounded border border-zinc-800/80 bg-black/20 p-2.5"
                    >
                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                        <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${severityStyle(finding.severity)}`}>
                          {finding.severity}
                        </span>
                        {finding.fileName && (
                          <span className="mono ml-auto text-[10px] text-zinc-600">
                            {finding.fileName}
                            {finding.line ? `:${finding.line}${finding.column ? `:${finding.column}` : ""}` : ""}
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-medium leading-5 text-zinc-200">{finding.title}</p>
                      <p className="text-[11px] leading-4 text-zinc-500">{finding.detail}</p>
                      {finding.snippet && (
                        <pre className="mono mt-2 overflow-x-auto rounded border border-zinc-800/80 bg-black/30 px-2.5 py-2 text-[10px] leading-4 text-zinc-500">
                          {finding.snippet}
                        </pre>
                      )}
                      {finding.autoFix && (
                        <pre className="mono mt-2 overflow-x-auto rounded border border-emerald-500/10 bg-emerald-950/10 px-2.5 py-2 text-[10px] leading-4 text-emerald-100/70">
                          {finding.autoFix}
                        </pre>
                      )}
                    </article>
                  ))}
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Home() {
  const [sampleId, setSampleId] = useState(samples[0]!.id);
  const [language, setLanguage] = useState<Language>(samples[0]!.language);
  const [fileName, setFileName] = useState(samples[0]!.fileName);
  const [code, setCode] = useState(samples[0]!.code);
  const [mode, setMode] = useState<AuditMode>("code");
  const [prUrl, setPrUrl] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [job, setJob] = useState<AuditState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiSettings>({
    provider: "openai",
    model: "gpt-4o-mini",
    apiKey: "",
  });
  const [aiSettingsSaved, setAiSettingsSaved] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
  const [serverAiMode, setServerAiMode] = useState<"unknown" | "live" | "mock" | "unavailable">(
    "unknown",
  );
  const [isDragging, setIsDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventSource = useRef<EventSource | null>(null);

  const isRunning =
    isSubmitting || (job !== null && (job.status === "waiting" || job.status === "active"));
  const phase = job ? getPhase(job) : "";
  const aiIsLive =
    serverAiMode === "live" ||
    (aiSettingsSaved &&
      (aiSettings.provider === "ollama" || aiSettings.apiKey.trim().length > 0));
  const aiStatusLabel = aiIsLive
    ? "Live AI Connected"
    : serverAiMode === "unknown"
      ? "Checking AI Mode"
      : serverAiMode === "unavailable"
        ? "AI Status Unavailable"
        : "Mock Mode";

  useEffect(() => {
    let cancelled = false;
    try {
      const stored = window.localStorage.getItem(aiSettingsStorageKey);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<AiSettings>;
        if (
          isAiProvider(parsed.provider) &&
          typeof parsed.model === "string" &&
          aiModelOptions[parsed.provider].some((option) => option.value === parsed.model) &&
          typeof parsed.apiKey === "string" &&
          (parsed.provider === "ollama" || parsed.apiKey.trim().length > 0)
        ) {
          setAiSettings({
            provider: parsed.provider,
            model: parsed.model,
            apiKey: parsed.apiKey,
          });
          setAiSettingsSaved(true);
        } else {
          setAiSettingsError("Saved AI settings are invalid. Review them before starting another audit.");
        }
      }
    } catch {
      setAiSettingsError("Could not read saved AI settings from this browser.");
    }

    void fetch(`${apiBase}/health`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`API health request failed (${response.status})`);
        const health = (await response.json()) as { ai?: { mode?: string } };
        if (!cancelled) {
          setServerAiMode(health.ai?.mode === "live" ? "live" : "mock");
        }
      })
      .catch(() => {
        if (!cancelled) setServerAiMode("unavailable");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const selectSample = (id: string) => {
    const sample = samples.find((candidate) => candidate.id === id);
    if (!sample) return;
    setSampleId(sample.id);
    setLanguage(sample.language);
    setFileName(sample.fileName);
    setCode(sample.code);
    setJob(null);
    setError(null);
  };

  const selectLanguage = (nextLanguage: Language) => {
    const sample = samples.find((candidate) => candidate.language === nextLanguage);
    setLanguage(nextLanguage);
    if (sample) {
      setSampleId(sample.id);
      setFileName(sample.fileName);
      setCode(sample.code);
    } else {
      setFileName(`src/main.${languageExtensions[nextLanguage]}`);
      setSampleId("");
    }
    setJob(null);
  };

  const loadFile = async (file: File) => {
    const extension = file.name.split(".").pop()?.toLowerCase();
    const detected = extension ? supportedExtensions[extension] : undefined;
    if (!detected) {
      setError("Unsupported file extension. Supported: JS/TS/TSX, Rust, Python, Go, Java, C/C++, and C#.");
      return;
    }
    try {
      if (file.size > 1_000_000) {
        throw new Error("File exceeds the API's 1 MB audit input limit.");
      }
      const contents = await file.text();
      setLanguage(detected);
      setFileName(file.name);
      setCode(contents);
      setSampleId("");
      setMode("code");
      setJob(null);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read the selected file.");
    }
  };

  const pollJob = useCallback(async (jobId: string) => {
    try {
      const response = await fetch(`${apiBase}/api/audit/${encodeURIComponent(jobId)}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const message = await response.text();
        throw new Error(message || `Audit status request failed (${response.status})`);
      }

      const nextJob = normalizeAuditState((await response.json()) as AuditState);
      setJob(nextJob);
      if (nextJob.status === "waiting" || nextJob.status === "active") {
        pollTimer.current = setTimeout(() => void pollJob(jobId), 500);
      } else {
        eventSource.current?.close();
        eventSource.current = null;
        setIsSubmitting(false);
      }
    } catch (cause) {
      eventSource.current?.close();
      eventSource.current = null;
      setError(cause instanceof Error ? cause.message : "Could not load audit status.");
      setIsSubmitting(false);
    }
  }, []);

  const streamJob = useCallback((jobId: string) => {
    if (typeof EventSource === "undefined") {
      void pollJob(jobId);
      return;
    }
    const source = new EventSource(
      `${apiBase}/api/audit/${encodeURIComponent(jobId)}/stream`,
    );
    eventSource.current = source;
    source.onmessage = (event) => {
      try {
        const nextJob = normalizeAuditState(JSON.parse(event.data) as AuditState);
        if (nextJob.status === "completed") {
          source.close();
          if (eventSource.current === source) eventSource.current = null;
          void (async () => {
            try {
              const response = await fetch(
                `${apiBase}/api/audit/${encodeURIComponent(jobId)}`,
                { cache: "no-store" },
              );
              if (!response.ok) {
                throw new Error(`Final audit result request failed (${response.status})`);
              }
              const finalJob = normalizeAuditState(
                (await response.json()) as AuditState,
              );
              setJob(
                normalizeAuditState({
                  ...nextJob,
                  ...finalJob,
                  rust: finalJob.rust ?? nextJob.rust,
                  ai: finalJob.ai ?? nextJob.ai,
                  benchmark: finalJob.benchmark ?? nextJob.benchmark,
                }),
              );
            } catch (cause) {
              setJob(nextJob);
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Could not load the completed audit result.",
              );
            } finally {
              setIsSubmitting(false);
            }
          })();
          return;
        }

        setJob(nextJob);
        if (nextJob.status === "failed") {
          source.close();
          if (eventSource.current === source) eventSource.current = null;
          setIsSubmitting(false);
        }
      } catch {
        source.close();
        if (eventSource.current === source) eventSource.current = null;
        setError("The audit progress stream returned invalid data.");
        setIsSubmitting(false);
      }
    };
    source.onerror = () => {
      source.close();
      if (eventSource.current === source) eventSource.current = null;
      void pollJob(jobId);
    };
  }, [pollJob]);

  useEffect(
    () => () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      eventSource.current?.close();
    },
    [],
  );

  const saveAiSettings = () => {
    const nextSettings = { ...aiSettings, apiKey: aiSettings.apiKey.trim() };
    if (nextSettings.provider !== "ollama" && !nextSettings.apiKey) {
      setAiSettingsError(`Enter an API key for ${nextSettings.provider}.`);
      return;
    }
    try {
      window.localStorage.setItem(aiSettingsStorageKey, JSON.stringify(nextSettings));
      setAiSettings(nextSettings);
      setAiSettingsSaved(true);
      setAiSettingsError(null);
      setAiSettingsOpen(false);
    } catch {
      setAiSettingsError("Could not save the AI settings in browser localStorage.");
    }
  };

  const clearAiSettings = () => {
    try {
      window.localStorage.removeItem(aiSettingsStorageKey);
      setAiSettings({
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "",
      });
      setAiSettingsSaved(false);
      setAiSettingsError(null);
    } catch {
      setAiSettingsError("Could not remove the saved AI settings from this browser.");
    }
  };

  const runAudit = async () => {
    if (isRunning || (mode === "code" && !code.trim()) || (mode === "github" && !prUrl.trim())) return;
    setIsSubmitting(true);
    setError(null);
    setJob(null);
    if (pollTimer.current) clearTimeout(pollTimer.current);
    eventSource.current?.close();
    eventSource.current = null;

    try {
      const endpoint = mode === "github" ? "/api/audit/github-pr" : "/api/audit";
      const aiPayload = aiSettingsSaved
        ? {
            apiKey: aiSettings.apiKey,
            provider: aiSettings.provider,
            model: aiSettings.model,
          }
        : {};
      const payload =
        mode === "github"
          ? { prUrl, ...(githubToken ? { githubToken } : {}), ...aiPayload }
          : { code, language, fileName, ...aiPayload };
      const response = await fetch(`${apiBase}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(body?.error ?? `Audit request failed (${response.status})`);
      }
      const { jobId } = (await response.json()) as { jobId?: string };
      if (!jobId) throw new Error("The API did not return an audit job ID.");
      setJob({ jobId, status: "waiting" });
      setIsSubmitting(false);
      streamJob(jobId);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : "Could not submit audit.");
    }
  };

  const copyMcpConfig = async () => {
    const config = JSON.stringify(
      {
        mcpServers: {
          "polypulse-ai": {
            command: "npx",
            args: ["-y", "polypulse-mcp"],
          },
        },
      },
      null,
      2,
    );
    await navigator.clipboard.writeText(config);
    setMcpCopied(true);
    window.setTimeout(() => setMcpCopied(false), 1600);
  };

  const copyAutoFix = async () => {
    if (!job?.ai?.autoFix) return;
    await navigator.clipboard.writeText(job.ai.autoFix);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const rustFindings = job?.rust?.findings ?? [];
  const aiFindings = job?.ai?.findings ?? [];
  const rustPanelFindings: FindingPanelItem[] = rustFindings.map((finding) => ({
    rule: finding.rule,
    severity: finding.severity,
    title: finding.message,
    detail: finding.message,
    fileName: finding.fileName ?? job?.rust?.fileName ?? fileName,
    line: finding.line,
    column: finding.column,
    snippet: finding.snippet,
  }));
  const aiPanelFindings: FindingPanelItem[] = aiFindings.map((finding) => ({
    rule: finding.rule ?? "ai-review",
    severity: finding.severity,
    title: finding.title,
    detail: finding.detail,
    fileName: finding.fileName,
    line: finding.line,
    column: finding.column,
    autoFix: finding.autoFix,
  }));
  const telemetry = useMemo(
    () => [
      {
        label: "Rust scan latency",
        value: job?.rust ? formatMs(job.rust.executionTimeMs) : "—",
        unit: job?.rust ? "ms" : "ms",
        icon: Zap,
        color: "text-emerald-300",
      },
      {
        label: "LLM review latency",
        value: job?.ai ? formatMs(job.ai.llmReviewDurationMs) : "—",
        unit: "ms",
        icon: Activity,
        color: "text-cyan-300",
      },
      {
        label: "Complexity score",
        value: job?.rust ? String(job.rust.complexityScore) : "—",
        unit: job?.rust ? "score" : "score",
        icon: Cpu,
        color: "text-violet-300",
      },
      {
        label: "Estimated tokens saved",
        value: job?.benchmark ? String(job.benchmark.tokensSaved) : "—",
        unit: "tokens",
        icon: Sparkles,
        color: "text-amber-300",
      },
    ],
    [job],
  );

  const steps = [
    { id: "queued", label: "Queued in BullMQ" },
    { id: "rust-scan", label: "Scanning via Rust AST" },
    { id: "ai-review", label: "AI Agent Analyzing" },
    { id: "completed", label: "Completed" },
  ];
  const currentStep =
    phase === "failed" ? -1 : Math.max(0, steps.findIndex((step) => step.id === phase));

  return (
    <main className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-zinc-800/90 bg-[#09090b]/90 backdrop-blur-xl">
        <div className="mx-auto flex h-[66px] max-w-[1440px] items-center justify-between px-5 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-400/10 text-emerald-300">
              <Activity size={18} strokeWidth={2.4} />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold tracking-tight text-zinc-100">PolyPulse</span>
              <span className="text-sm font-medium tracking-tight text-emerald-300">AI</span>
              <span className="ml-1 hidden rounded border border-zinc-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500 sm:inline">
                Code audit
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 sm:gap-4">
            <div className="hidden items-center gap-2 text-xs text-zinc-500 sm:flex">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-40" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              API gateway
              <span className="mono text-zinc-600">:4000</span>
            </div>
            <a
              href="http://localhost:16686"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800"
            >
              <Activity size={14} className="text-cyan-300" />
              <span className="hidden sm:inline">Jaeger traces</span>
              <ArrowUpRight size={13} className="text-zinc-500" />
            </a>
            <button
              onClick={() => setAiSettingsOpen(true)}
              title={`AI provider status: ${aiStatusLabel}`}
              className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition ${
                aiIsLive
                  ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-200 hover:bg-emerald-500/10"
                  : "border-amber-500/25 bg-amber-500/[0.06] text-amber-200 hover:bg-amber-500/10"
              }`}
            >
              <BrainCircuit size={14} />
              <span className="hidden sm:inline">AI Provider</span>
              <span className="rounded-full border border-current/20 px-1.5 py-0.5 text-[9px]">
                {aiIsLive
                  ? "Live"
                  : serverAiMode === "unknown"
                    ? "…"
                    : serverAiMode === "unavailable"
                      ? "Offline"
                      : "Mock"}
              </span>
            </button>
            <button
              onClick={() => setMcpOpen(true)}
              className="inline-flex h-9 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800"
            >
              <Code2 size={14} className="text-emerald-300" />
              <span className="hidden sm:inline">Connect IDE</span>
            </button>
            <div className="hidden h-7 w-7 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-[10px] font-semibold text-zinc-300 sm:flex">
              PP
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1440px] px-5 pb-16 pt-8 lg:px-8 lg:pt-11">
        <div className="mb-8 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <div className="mb-3 flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.18em] text-zinc-500">
              <GitBranch size={13} />
              Workspace / local audit
            </div>
            <h1 className="text-2xl font-semibold tracking-[-0.04em] text-zinc-50 sm:text-[30px]">
              Autonomous code review
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-zinc-500">
              Fast Rust static analysis paired with a deep AI review. Submit code and follow every
              stage in real time.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 sm:self-auto">
            <CircleDot size={14} className={isRunning ? "animate-pulse text-cyan-300" : "text-zinc-500"} />
            <span className="text-xs text-zinc-400">Queue</span>
            <span className="mono text-xs font-medium text-zinc-200">
              {isRunning ? "processing" : job?.status ?? "idle"}
            </span>
          </div>
        </div>

        <section aria-label="Audit telemetry" className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {telemetry.map(({ label, value, unit, icon: Icon, color }) => (
            <div
              key={label}
              className="rounded-lg border border-zinc-800 bg-[#0e0e11]/90 px-4 py-4 transition hover:border-zinc-700"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-500">{label}</span>
                <Icon size={15} className={color} />
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="mono text-[25px] font-medium tracking-tight text-zinc-100">{value}</span>
                <span className="mono text-[11px] text-zinc-600">{unit}</span>
              </div>
            </div>
          ))}
        </section>

        {job?.benchmark && (
          <section className="mb-6 rounded-lg border border-emerald-500/20 bg-gradient-to-r from-emerald-500/[0.07] via-[#0e0e11] to-cyan-500/[0.05] p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-zinc-100">Real token &amp; cost benchmark</div>
                <p className="mt-1 text-[11px] text-zinc-500">cl100k_base · standard verbose prompt vs optimized PolyPulse context</p>
              </div>
              <div className="rounded-md border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-200">
                {job.benchmark.reductionPercent.toFixed(1)}% tokens cut
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="space-y-3">
                <div>
                  <div className="mb-1.5 flex justify-between text-[11px]">
                    <span className="text-zinc-400">Standard AI tools</span>
                    <span className="mono text-zinc-300">{job.benchmark.standardToolTokens.toLocaleString()} tokens</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-800"><div className="h-full w-full rounded-full bg-zinc-500" /></div>
                </div>
                <div>
                  <div className="mb-1.5 flex justify-between text-[11px]">
                    <span className="text-emerald-200">PolyPulse Rust + AI</span>
                    <span className="mono text-emerald-100">{job.benchmark.polypulseTokens.toLocaleString()} tokens</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
                    <div className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" style={{ width: `${Math.max(2, Math.min(100, (job.benchmark.polypulseTokens / Math.max(1, job.benchmark.standardToolTokens)) * 100))}%` }} />
                  </div>
                </div>
              </div>
              <div className="min-w-36 rounded-lg border border-zinc-800 bg-black/20 px-4 py-3 sm:text-right">
                <div className="text-[10px] uppercase tracking-wider text-zinc-500">Est. saved / 1k runs</div>
                <div className="mono mt-1 text-xl font-semibold text-emerald-200">${job.benchmark.estimatedUsdSavedPer1kRuns.toFixed(4)}</div>
              </div>
            </div>
          </section>
        )}

        {job && (
          <section className="mb-6 rounded-lg border border-zinc-800 bg-[#0e0e11]/90 px-4 py-4 sm:px-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {job.status === "failed" ? (
                  <ShieldAlert size={15} className="text-rose-300" />
                ) : job.status === "completed" ? (
                  <Check size={15} className="text-emerald-300" />
                ) : (
                  <LoaderCircle size={15} className="animate-spin text-cyan-300" />
                )}
                <span className="text-xs font-semibold text-zinc-200">
                  {job.status === "failed" ? "Audit failed" : "Audit pipeline"}
                </span>
                <span className="mono rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[10px] text-zinc-500">
                  job {job.jobId}
                </span>
              </div>
              <span className="mono text-[10px] uppercase tracking-wider text-zinc-500">
                {job.status}
              </span>
            </div>
            {job.status === "failed" ? (
              <p className="mono rounded-md border border-rose-500/20 bg-rose-500/5 p-3 text-xs leading-5 text-rose-200">
                {job.failedReason ?? "The worker could not complete this audit."}
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-4">
                {steps.map((step, index) => {
                  const done = job.status === "completed" || index < currentStep;
                  const active = job.status !== "completed" && index === currentStep;
                  return (
                    <div
                      key={step.id}
                      className={`flex items-center gap-2 rounded-md border px-3 py-2.5 text-xs ${
                        done
                          ? "border-emerald-500/20 bg-emerald-500/[0.06] text-emerald-200"
                          : active
                            ? "border-cyan-500/25 bg-cyan-500/[0.06] text-cyan-100"
                            : "border-zinc-800 bg-zinc-950/50 text-zinc-600"
                      }`}
                    >
                      {done ? (
                        <Check size={13} />
                      ) : active ? (
                        <LoaderCircle size={13} className="animate-spin" />
                      ) : (
                        <span className="mono text-[10px]">0{index + 1}</span>
                      )}
                      {step.label}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {error && (
          <div role="alert" className="mb-6 rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-4 py-3 text-sm text-rose-200">
            <span className="font-medium">Request error:</span> {error}
            <span className="ml-2 text-rose-300/70">Check the gateway at {apiBase}.</span>
          </div>
        )}

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.05fr)_minmax(440px,0.95fr)]">
          <section className="overflow-hidden rounded-lg border border-zinc-800 bg-[#0e0e11]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <Code2 size={15} className="text-zinc-400" />
                <div className="flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
                  <button onClick={() => setMode("code")} className={`rounded px-2.5 py-1.5 text-[11px] font-medium ${mode === "code" ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}>
                    Code Sandbox
                  </button>
                  <button onClick={() => setMode("github")} className={`rounded px-2.5 py-1.5 text-[11px] font-medium ${mode === "github" ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}>
                    GitHub PR URL
                  </button>
                </div>
              </div>
              {mode === "code" && <div className="flex items-center gap-2">
                <select
                  aria-label="Sample code preset"
                  value={sampleId}
                  onChange={(event) => selectSample(event.target.value)}
                  className="max-w-[190px] appearance-none rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-2 pr-7 text-[11px] text-zinc-400 outline-none focus:border-zinc-600"
                >
                  <option value="">Custom code</option>
                  {samples.map((sample) => (
                    <option key={sample.id} value={sample.id}>
                      {sample.title}
                    </option>
                  ))}
                </select>
                <ChevronDown size={12} className="-ml-7 pointer-events-none text-zinc-500" />
              </div>}
            </div>

            {mode === "github" && (
              <div className="space-y-3 p-4">
                <label className="block text-xs font-medium text-zinc-300" htmlFor="pr-url">Pull request URL</label>
                <input id="pr-url" type="url" value={prUrl} onChange={(event) => setPrUrl(event.target.value)} placeholder="https://github.com/owner/repository/pull/123" className="mono h-10 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-emerald-500/40" />
                <input type="password" autoComplete="off" value={githubToken} onChange={(event) => setGithubToken(event.target.value)} placeholder="GitHub token (optional for private repositories)" className="mono h-10 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-emerald-500/40" />
                <p className="text-[11px] text-zinc-600">Public PRs work without a token. The optional token is sent to the API only for this request.</p>
              </div>
            )}

            {mode === "code" && (
            <>
            <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/80 px-4 py-3">
              <div className="flex h-8 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2.5">
                <FileCode2 size={13} className="text-zinc-500" />
                <input
                  aria-label="File name"
                  value={fileName}
                  onChange={(event) => setFileName(event.target.value)}
                  className="mono w-40 bg-transparent text-xs text-zinc-300 outline-none placeholder:text-zinc-700"
                  placeholder="file.ts"
                />
              </div>
              <select
                aria-label="Language"
                value={language}
                onChange={(event) => selectLanguage(event.target.value as Language)}
                className="h-8 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-400 outline-none focus:border-zinc-600"
              >
                <option value="typescript">TypeScript</option>
                <option value="javascript">JavaScript</option>
                <option value="rust">Rust</option>
                <option value="python">Python</option>
                <option value="go">Go</option>
                <option value="java">Java</option>
                <option value="c">C</option>
                <option value="cpp">C++</option>
                <option value="csharp">.NET (C#)</option>
              </select>
              <input
                ref={fileInput}
                type="file"
                accept=".js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.h,.cpp,.cc,.cxx,.cs"
                className="hidden"
                onChange={(event) => {
                  const selectedFile = event.target.files?.[0];
                  if (selectedFile) void loadFile(selectedFile);
                  event.currentTarget.value = "";
                }}
              />
              <button onClick={() => fileInput.current?.click()} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-[11px] text-zinc-300 hover:border-zinc-700">
                <FileUp size={13} /> Upload File
              </button>
              <span className="ml-auto inline-flex items-center gap-1.5 text-[10px] text-zinc-600">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Editor ready
              </span>
            </div>

            <div
              className={`relative ${isDragging ? "ring-1 ring-inset ring-emerald-400/70" : ""}`}
              onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setIsDragging(false);
                const droppedFile = event.dataTransfer.files[0];
                if (droppedFile) void loadFile(droppedFile);
              }}
            >
              {isDragging && <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-emerald-950/80 text-sm font-medium text-emerald-200">Drop a supported source file to load it</div>}
              <div className="pointer-events-none absolute inset-y-0 left-0 w-12 border-r border-zinc-800/70 bg-zinc-950/30 px-3 pt-4 text-right">
                <div className="mono select-none text-[12px] leading-[22px] text-zinc-700">
                  {Array.from({ length: Math.max(1, code.split("\n").length) }, (_, index) => (
                    <div key={index}>{index + 1}</div>
                  ))}
                </div>
              </div>
              <textarea
                aria-label="Code to audit"
                spellCheck={false}
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  setSampleId("");
                }}
                className="scrollbar-thin mono block min-h-[390px] w-full resize-y bg-transparent py-4 pl-[60px] pr-5 text-[12px] leading-[22px] text-zinc-300 outline-none placeholder:text-zinc-700 focus:bg-emerald-400/[0.01]"
                placeholder="Paste code to audit..."
              />
            </div>
            </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 px-4 py-3.5">
              <div className="flex items-center gap-2 text-[11px] text-zinc-600">
                <Clock3 size={13} />
                Rust scan target &lt; 15 ms
                <span className="text-zinc-800">·</span>
                {mode === "code" ? `${code.split("\n").length} lines` : "GitHub REST diff"}
              </div>
              <button
                onClick={() => void runAudit()}
                disabled={isRunning || (mode === "code" ? !code.trim() : !prUrl.trim())}
                className="inline-flex h-9 items-center gap-2 rounded-md bg-emerald-400 px-3.5 text-xs font-semibold text-[#07120e] shadow-[0_0_20px_rgba(52,211,153,0.08)] transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isRunning ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={13} fill="currentColor" />}
                {isRunning ? "Audit running" : "Run PolyPulse Audit"}
              </button>
            </div>
          </section>

          <div className="grid gap-5">
            <section className="overflow-hidden rounded-lg border border-zinc-800 bg-[#0e0e11]">
              <PanelHeading
                icon={ShieldAlert}
                title="Rust Static Engine Findings"
                detail="Fast deterministic pre-scan · secrets · complexity · unsafe patterns"
                accent="text-emerald-300"
              />
              <FindingsPanel
                findings={rustPanelFindings}
                emptyMessage={
                  job?.status === "completed"
                    ? "No static findings detected."
                    : "Run an audit to inspect static findings."
                }
              />
            </section>

            <section className="overflow-hidden rounded-lg border border-zinc-800 bg-[#0e0e11]">
              <PanelHeading
                icon={Sparkles}
                title="AI Agent Deep Review"
                detail={job?.ai?.mock ? "Mock review mode · set OPENAI_API_KEY for semantic analysis" : "Logic · performance · security"}
                accent="text-cyan-300"
              />
              <FindingsPanel
                findings={aiPanelFindings}
                emptyMessage={
                  job?.status === "completed"
                    ? "Review returned no findings."
                    : "AI findings will appear after the Rust scan."
                }
              />
              <div className="border-t border-zinc-800 px-4 py-3">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-medium text-zinc-300">Suggested auto-fix</div>
                    <div className="mt-1 text-[10px] text-zinc-600">Generated from the current audit result</div>
                  </div>
                  <button
                    onClick={() => void copyAutoFix()}
                    disabled={!job?.ai?.autoFix}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {copied ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                    {copied ? "Copied" : "Copy Auto-Fix"}
                  </button>
                </div>
                <pre className="scrollbar-thin mono max-h-36 overflow-auto rounded-md border border-zinc-800 bg-black/30 p-3 text-[10px] leading-4 text-zinc-500">
                  {job?.ai?.autoFix ?? "// Auto-fix will be available when the audit completes."}
                </pre>
              </div>
            </section>
          </div>
        </div>

        {mcpOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setMcpOpen(false)}>
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="mcp-title"
              className="w-full max-w-xl rounded-xl border border-zinc-700 bg-[#101013] p-5 shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-4 flex items-start justify-between">
                <div>
                  <h2 id="mcp-title" className="text-sm font-semibold text-zinc-100">Connect your IDE</h2>
                  <p className="mt-1 text-xs text-zinc-500">Run the published MCP server without installing Rust or cloning the repo.</p>
                </div>
                <button aria-label="Close" onClick={() => setMcpOpen(false)} className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"><X size={16} /></button>
              </div>
              <div className="mb-3 flex gap-2 text-[10px] text-zinc-500">
                <span className="rounded border border-zinc-800 px-2 py-1">Cursor</span>
                <span className="rounded border border-zinc-800 px-2 py-1">Claude Code</span>
                <span className="rounded border border-zinc-800 px-2 py-1">Windsurf</span>
              </div>
              <pre className="mono overflow-x-auto rounded-md border border-zinc-800 bg-black/40 p-4 text-xs leading-5 text-emerald-100">
{`{
  "mcpServers": {
    "polypulse-ai": {
      "command": "npx",
      "args": ["-y", "polypulse-mcp"]
    }
  }
}`}
              </pre>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-[11px] text-zinc-600">No Rust or repo clone required</span>
                <button onClick={() => void copyMcpConfig()} className="inline-flex h-8 items-center gap-2 rounded-md bg-emerald-400 px-3 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-300">
                  {mcpCopied ? <Check size={12} /> : <Copy size={12} />}
                  {mcpCopied ? "Copied" : "Copy mcp.json"}
                </button>
              </div>
              <details className="mt-4 border-t border-zinc-800 pt-3">
                <summary className="cursor-pointer text-[11px] text-zinc-400">From Source</summary>
                <pre className="mono mt-2 overflow-x-auto rounded-md border border-zinc-800 bg-black/40 p-3 text-[10px] leading-4 text-zinc-400">
{`{
  "mcpServers": {
    "polypulse-ai": {
      "command": "node",
      "args": ["apps/mcp-server/dist/index.js"],
      "env": { "POLYPULSE_REPO_ROOT": "C:/path/to/polypulse-ai" }
    }
  }
}`}
                </pre>
              </details>
            </section>
          </div>
        )}

        {aiSettingsOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            onClick={() => setAiSettingsOpen(false)}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="ai-settings-title"
              className="w-full max-w-lg rounded-xl border border-zinc-700 bg-[#101013] p-5 shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-5 flex items-start justify-between">
                <div>
                  <h2 id="ai-settings-title" className="text-sm font-semibold text-zinc-100">
                    AI Settings · Bring your own key
                  </h2>
                  <p className="mt-1 text-xs text-zinc-500">
                    Configure a provider for semantic review and focused code fixes.
                  </p>
                </div>
                <button
                  aria-label="Close"
                  onClick={() => setAiSettingsOpen(false)}
                  className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">AI provider</span>
                  <select
                    value={aiSettings.provider}
                    onChange={(event) => {
                      const provider = event.target.value;
                      if (!isAiProvider(provider)) return;
                      setAiSettings({
                        provider,
                        model: aiModelOptions[provider][0]!.value,
                        apiKey: "",
                      });
                      setAiSettingsSaved(false);
                      setAiSettingsError(null);
                    }}
                    className="h-10 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 outline-none focus:border-emerald-500/50"
                  >
                    <option value="openai">OpenAI</option>
                    <option value="groq">Groq · Free tier</option>
                    <option value="openrouter">OpenRouter</option>
                    <option value="ollama">Local Ollama</option>
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">Model</span>
                  <select
                    value={aiSettings.model}
                    onChange={(event) => {
                      setAiSettings((current) => ({ ...current, model: event.target.value }));
                      setAiSettingsSaved(false);
                    }}
                    className="h-10 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 outline-none focus:border-emerald-500/50"
                  >
                    {aiModelOptions[aiSettings.provider].map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                    API key {aiSettings.provider === "ollama" ? "(optional)" : ""}
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={aiSettings.apiKey}
                    onChange={(event) => {
                      setAiSettings((current) => ({ ...current, apiKey: event.target.value }));
                      setAiSettingsSaved(false);
                    }}
                    placeholder={aiSettings.provider === "groq" ? "gsk_..." : "Paste provider key"}
                    className="mono h-10 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-emerald-500/50"
                  />
                </label>

                {aiSettings.provider === "ollama" && (
                  <p className="rounded-md border border-zinc-800 bg-zinc-950/70 p-3 text-[11px] leading-5 text-zinc-500">
                    Ollama must be reachable from the API gateway at{" "}
                    <span className="mono text-zinc-300">127.0.0.1:11434</span>.
                  </p>
                )}
                <p className="rounded-md border border-amber-500/15 bg-amber-500/[0.04] p-3 text-[11px] leading-5 text-zinc-500">
                  The key is saved in this browser&apos;s localStorage and sent only with an audit
                  request. The gateway keeps it in process memory for that job, not in Redis or job
                  results. LocalStorage is not encrypted; avoid shared browsers.
                </p>
                {aiSettingsError && (
                  <p role="alert" className="text-xs text-rose-300">{aiSettingsError}</p>
                )}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] text-zinc-600">
                  Current mode: <span className={aiIsLive ? "text-emerald-300" : "text-amber-300"}>{aiStatusLabel}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={clearAiSettings}
                    className="h-9 rounded-md border border-zinc-800 px-3 text-xs text-zinc-400 hover:bg-zinc-900"
                  >
                    Remove saved key
                  </button>
                  <button
                    type="button"
                    onClick={saveAiSettings}
                    className="inline-flex h-9 items-center gap-2 rounded-md bg-emerald-400 px-3 text-xs font-semibold text-zinc-950 hover:bg-emerald-300"
                  >
                    <Check size={13} />
                    Save in browser
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 pt-4 text-[10px] text-zinc-600">
          <span>PolyPulse AI · Local audit workspace</span>
          <span className="mono">API {apiBase} · Jaeger localhost:16686</span>
        </footer>
      </div>
    </main>
  );
}
