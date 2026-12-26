"use client";

import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleDot,
  Clock3,
  Code2,
  Copy,
  Cpu,
  FileCode2,
  GitBranch,
  LoaderCircle,
  Play,
  ShieldAlert,
  Sparkles,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Language = "typescript" | "javascript" | "rust" | "python";
type JobStatus = "waiting" | "active" | "completed" | "failed";

interface RustFinding {
  rule: string;
  severity: "low" | "medium" | "high" | "critical";
  message: string;
  line: number;
  column: number;
  snippet: string;
}

interface RustReport {
  findings: RustFinding[];
  complexityScore: number;
  executionTimeMs: number;
  linesAnalyzed: number;
}

interface AiFinding {
  severity: "low" | "medium" | "high" | "critical";
  title: string;
  detail: string;
  autoFix?: string;
}

interface AiReview {
  summary: string;
  findings: AiFinding[];
  autoFix: string;
  mock: boolean;
  tokensSaved?: number;
  llmReviewDurationMs: number;
}

interface AuditState {
  jobId: string;
  status: JobStatus;
  progress?: number | { phase?: string; progress?: number };
  attemptsMade?: number;
  failedReason?: string;
  rust?: RustReport;
  ai?: AiReview;
}

interface Sample {
  id: string;
  title: string;
  fileName: string;
  language: Language;
  code: string;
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
    id: "nested-loop",
    title: "Sample 2: Nested Loop Complexity",
    fileName: "src/matcher.ts",
    language: "typescript",
    code: `function findMatches(left: string[], right: string[]) {
  const matches: string[] = [];
  for (const item of left) {
    for (const candidate of right) {
      if (item === candidate) matches.push(item);
    }
  }
  return matches;
}`,
  },
  {
    id: "clean",
    title: "Sample 3: Clean Rust/TS Code",
    fileName: "src/format.ts",
    language: "typescript",
    code: `export function formatLabel(name: string, count: number): string {
  return \`\${name}: \${count}\`;
}`,
  },
];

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

export default function Home() {
  const [sampleId, setSampleId] = useState(samples[0]!.id);
  const [language, setLanguage] = useState<Language>(samples[0]!.language);
  const [fileName, setFileName] = useState(samples[0]!.fileName);
  const [code, setCode] = useState(samples[0]!.code);
  const [job, setJob] = useState<AuditState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isRunning =
    isSubmitting || (job !== null && (job.status === "waiting" || job.status === "active"));
  const phase = job ? getPhase(job) : "";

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

  const loadJob = useCallback(async (jobId: string) => {
    try {
      const response = await fetch(`${apiBase}/api/audit/${encodeURIComponent(jobId)}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const message = await response.text();
        throw new Error(message || `Audit status request failed (${response.status})`);
      }

      const nextJob = (await response.json()) as AuditState;
      setJob(nextJob);
      if (nextJob.status === "waiting" || nextJob.status === "active") {
        pollTimer.current = setTimeout(() => void loadJob(jobId), 500);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load audit status.");
      setIsSubmitting(false);
    }
  }, []);

  useEffect(
    () => () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    },
    [],
  );

  const runAudit = async () => {
    if (isRunning || !code.trim()) return;
    setIsSubmitting(true);
    setError(null);
    setJob(null);
    if (pollTimer.current) clearTimeout(pollTimer.current);

    try {
      const response = await fetch(`${apiBase}/api/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, language, fileName }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(body?.error ?? `Audit request failed (${response.status})`);
      }
      const { jobId } = (await response.json()) as { jobId?: string };
      if (!jobId) throw new Error("The API did not return a BullMQ job ID.");
      setJob({ jobId, status: "waiting" });
      setIsSubmitting(false);
      await loadJob(jobId);
    } catch (cause) {
      setIsSubmitting(false);
      setError(cause instanceof Error ? cause.message : "Could not submit audit.");
    }
  };

  const copyAutoFix = async () => {
    if (!job?.ai?.autoFix) return;
    await navigator.clipboard.writeText(job.ai.autoFix);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const rustFindings = job?.rust?.findings ?? [];
  const aiFindings = job?.ai?.findings ?? [];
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
        value: job?.ai ? String(job.ai.tokensSaved ?? 0) : "—",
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
    { id: "llm-review", label: "AI Agent Analyzing" },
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
                <span className="text-xs font-semibold text-zinc-200">Code sandbox</span>
                <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-500">
                  stdin → Rust
                </span>
              </div>
              <div className="flex items-center gap-2">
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
              </div>
            </div>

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
                onChange={(event) => setLanguage(event.target.value as Language)}
                className="h-8 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-400 outline-none focus:border-zinc-600"
              >
                <option value="typescript">TypeScript</option>
                <option value="javascript">JavaScript</option>
                <option value="rust">Rust</option>
                <option value="python">Python</option>
              </select>
              <span className="ml-auto inline-flex items-center gap-1.5 text-[10px] text-zinc-600">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Editor ready
              </span>
            </div>

            <div className="relative">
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

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 px-4 py-3.5">
              <div className="flex items-center gap-2 text-[11px] text-zinc-600">
                <Clock3 size={13} />
                Rust scan target &lt; 15 ms
                <span className="text-zinc-800">·</span>
                {code.split("\n").length} lines
              </div>
              <button
                onClick={() => void runAudit()}
                disabled={isRunning || !code.trim()}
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
              <div className="grid gap-2 p-4">
                {rustFindings.length === 0 ? (
                  <div className="flex min-h-[100px] flex-col items-center justify-center rounded-md border border-dashed border-zinc-800 bg-zinc-950/40 px-5 text-center">
                    <ShieldAlert size={17} className="mb-2 text-zinc-700" />
                    <p className="text-xs text-zinc-500">
                      {job?.status === "completed" ? "No static findings detected." : "Run an audit to inspect static findings."}
                    </p>
                  </div>
                ) : (
                  rustFindings.map((finding, index) => (
                    <article
                      key={`${finding.rule}-${finding.line}-${index}`}
                      className="rounded-md border border-zinc-800 bg-zinc-950/60 p-3.5"
                    >
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${severityStyle(finding.severity)}`}>
                          {finding.severity}
                        </span>
                        <span className="mono text-[10px] text-zinc-500">{finding.rule}</span>
                        <span className="mono ml-auto text-[10px] text-zinc-600">
                          {fileName}:{finding.line}:{finding.column}
                        </span>
                      </div>
                      <p className="text-xs leading-5 text-zinc-300">{finding.message}</p>
                      {finding.snippet && (
                        <pre className="mono mt-2 overflow-x-auto rounded border border-zinc-800/80 bg-black/30 px-2.5 py-2 text-[10px] leading-4 text-zinc-500">
                          {finding.snippet}
                        </pre>
                      )}
                    </article>
                  ))
                )}
              </div>
            </section>

            <section className="overflow-hidden rounded-lg border border-zinc-800 bg-[#0e0e11]">
              <PanelHeading
                icon={Sparkles}
                title="AI Agent Deep Review"
                detail={job?.ai?.mock ? "Mock review mode · set OPENAI_API_KEY for semantic analysis" : "Logic · performance · security"}
                accent="text-cyan-300"
              />
              <div className="grid gap-2 p-4">
                {aiFindings.length === 0 ? (
                  <div className="flex min-h-[90px] flex-col items-center justify-center rounded-md border border-dashed border-zinc-800 bg-zinc-950/40 px-5 text-center">
                    <Sparkles size={17} className="mb-2 text-zinc-700" />
                    <p className="text-xs text-zinc-500">
                      {job?.status === "completed" ? "Review returned no findings." : "AI findings will appear after the Rust scan."}
                    </p>
                  </div>
                ) : (
                  aiFindings.map((finding, index) => (
                    <article key={`${finding.title}-${index}`} className="rounded-md border border-zinc-800 bg-zinc-950/60 p-3.5">
                      <div className="mb-2 flex items-center gap-2">
                        <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${severityStyle(finding.severity)}`}>
                          {finding.severity}
                        </span>
                        <h3 className="text-xs font-medium text-zinc-200">{finding.title}</h3>
                      </div>
                      <p className="text-xs leading-5 text-zinc-500">{finding.detail}</p>
                      {finding.autoFix && (
                        <pre className="mono mt-2 overflow-x-auto rounded border border-zinc-800/80 bg-black/30 px-2.5 py-2 text-[10px] leading-4 text-zinc-400">
                          {finding.autoFix}
                        </pre>
                      )}
                    </article>
                  ))
                )}
              </div>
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

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 pt-4 text-[10px] text-zinc-600">
          <span>PolyPulse AI · Local audit workspace</span>
          <span className="mono">API {apiBase} · Jaeger localhost:16686</span>
        </footer>
      </div>
    </main>
  );
}
