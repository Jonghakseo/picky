/**
 * What the `cron` tool does where Picky is the scheduler: the commands of the Cron extension's `index.ts` on the same store, without its
 * daemon and LaunchAgent. The Host looks at the store every 30 seconds (`cron-scheduler.ts`), so nothing has to be told about a change.
 */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "../../platform/spawn.js";
import { folderKey } from "../../platform/paths.js";
import { GUARD_DEFAULT_TIMEOUT_MS, guardMode } from "./cron-guard.js";
import { cronRuleError, firstRun } from "./cron-schedule.js";
import { assertCronJobId, CronStoreFile, jobScope, writeCronPrompt, type CronJob, type CronStore } from "./cron-store.js";

export interface CronCaller {
  cwd: string;
  sessionId?: string | undefined;
  sessionFile?: string | undefined;
}

/** What `parseCronToolCommand` found. An empty `guard` or `model` removes it. */
export interface CronCommandParams {
  action: "list" | "history" | "status" | "upsert" | "update" | "remove" | "enable" | "disable" | "run";
  id?: string;
  name?: string;
  kind?: CronJob["kind"];
  schedule?: string;
  runAt?: string;
  promptMarkdown?: string;
  cwd?: string;
  scope?: NonNullable<CronJob["scope"]>;
  enabled?: boolean;
  once?: boolean;
  includePrompt?: boolean;
  guard?: string;
  guardMode?: "exit" | "changed";
  guardTimeoutMs?: number;
  model?: string;
}

export interface CronCommandResult {
  text: string;
  details?: Record<string, unknown>;
}

interface Owner {
  projectId: () => string;
  session?: { id: string; file: string };
}

const GUARD_STATE = ["lastGuardAt", "lastGuardExit", "lastGuardHash", "lastGuardError", "guardErrorStreak", "guardErrorSince"] as const;
const GUARD_FAILURES_TO_REPORT = 3;
const REPORT_FINISHED_MS = 24 * 60 * 60_000;

export type CronNoticeLanguage = "en" | "ko";
interface NoticeText {
  title(count: number): string;
  guardFailed(times: number): string;
  runFailed(exitCode: number): string;
  notDelivered: string;
  once: string;
  more: string;
}
const NOTICE_TEXT: Record<CronNoticeLanguage, NoticeText> = {
  en: {
    title: (count) => `Scheduled jobs that need attention: ${count}`, guardFailed: (times) => `guard failed ${times} times in a row`, runFailed: (exitCode) => `run failed (exit ${exitCode})`,
    notDelivered: "not delivered to its conversation", once: "ran once", more: "More: cron list · cron history",
  },
  ko: {
    title: (count) => `확인이 필요한 예약 작업 ${count}건`, guardFailed: (times) => `guard 실패 (${times}회 연속)`, runFailed: (exitCode) => `실행 실패 (exit ${exitCode})`,
    notDelivered: "세션 전달 실패", once: "한 번 실행", more: "자세히 보기: cron list · cron history",
  },
};

export class CronCommands {
  private readonly store: CronStoreFile;

  constructor(private readonly cronDir: string, private readonly now: () => Date = () => new Date()) {
    this.store = new CronStoreFile(cronDir);
  }

  async run(params: CronCommandParams, caller: CronCaller): Promise<CronCommandResult> {
    const owner = await ownerOf(caller);
    const visible = (jobs: CronJob[]): CronJob[] => jobs.filter((job) => isAccessible(job, owner) && (!params.scope || jobScope(job) === params.scope));
    switch (params.action) {
      case "list": {
        const jobs = visible((await this.store.load()).jobs);
        return { text: jobs.length === 0 ? "No accessible current cron jobs configured." : await this.format(`Current cron jobs (${jobs.length})`, jobs, params, false), details: { jobs } };
      }
      case "history": {
        const history = visible((await this.store.load()).history);
        return { text: history.length === 0 ? "No accessible completed one-shot cron jobs." : await this.format(`Cron history (${history.length})`, history, params, true), details: { history } };
      }
      case "status": {
        const store = await this.store.load();
        const [jobs, history] = [visible(store.jobs), visible(store.history)];
        const guardErrors = jobs.filter((job) => job.enabled && job.guard && job.lastGuardError).length;
        const lines = [
          "Scheduler: Picky runs the jobs itself while it is running",
          `Accessible jobs: ${jobs.length} current · ${jobs.filter((job) => job.enabled).length} active · ${jobs.filter((job) => job.guard).length} guarded · ${history.length} history${params.scope ? ` · scope ${params.scope}` : ""}`,
          ...(guardErrors > 0 ? [`Guard errors: ${guardErrors} job(s) (see cron list)`] : []),
        ];
        return { text: lines.join("\n"), details: { jobs, history } };
      }
      case "upsert":
      case "update": {
        const job = await this.upsert(params, caller, owner);
        return { text: `✓ ${params.action === "update" ? "Updated" : "Upserted"} cron job "${job.id}"\n\n${formatJob(job)}`, details: { job } };
      }
      case "remove": {
        const removed = await this.change(params, owner, (job, store) => { store.jobs.splice(store.jobs.indexOf(job), 1); });
        return { text: `✓ Removed cron job "${removed.id}".`, details: { removed } };
      }
      case "enable": {
        const job = await this.change(params, owner, (current) => {
          Object.assign(current, { enabled: true, disabledReason: undefined, completedAt: undefined });
          current.nextRunAt = firstRun(current, this.now());
        });
        return { text: `✓ Enabled cron job "${job.id}". Next run: ${job.nextRunAt ?? "—"}`, details: { job } };
      }
      case "disable": {
        const job = await this.change(params, owner, (current) => { Object.assign(current, { enabled: false, nextRunAt: undefined, disabledReason: "user_disabled" }); });
        return { text: `✓ Disabled cron job "${job.id}".`, details: { job } };
      }
      case "run": {
        const job = await this.change(params, owner, (current) => { Object.assign(current, { enabled: true, nextRunAt: this.now().toISOString(), disabledReason: undefined }); });
        return { text: `✓ Queued cron job "${job.id}" to run within 30 seconds${job.guard ? " (its guard still decides)" : ""}.`, details: { job } };
      }
    }
  }

  /** What a new session should say, in the app's language, about jobs that keep failing with nobody looking. Undefined when there are none. */
  async problems(caller: CronCaller, language: CronNoticeLanguage): Promise<string | undefined> {
    const text = NOTICE_TEXT[language];
    const owner = await ownerOf(caller);
    const store = await this.store.load();
    const accessible = (job: CronJob): boolean => isAccessible(job, owner);
    const lines: string[] = [];
    for (const job of store.jobs.filter(accessible)) {
      if (job.enabled && job.guard && (job.guardErrorStreak ?? 0) >= GUARD_FAILURES_TO_REPORT) lines.push(`- ${job.id}: ${text.guardFailed(job.guardErrorStreak ?? 0)}${job.lastGuardError ? ` · ${shorten(job.lastGuardError)}` : ""}`);
      const failure = job.disabledReason === "user_disabled" ? undefined : runFailure(job, text);
      if (failure) lines.push(`- ${job.id}: ${failure}`);
    }
    for (const job of store.history.filter(accessible)) {
      const finished = Date.parse(job.completedAt ?? job.lastRunAt ?? "");
      const failure = this.now().getTime() - finished <= REPORT_FINISHED_MS ? runFailure(job, text) : undefined;
      if (failure) lines.push(`- ${job.id} (${text.once}): ${failure}`);
    }
    return lines.length === 0 ? undefined : [text.title(lines.length), ...lines, text.more].join("\n");
  }

  private async change(params: CronCommandParams, owner: Owner, update: (job: CronJob, store: CronStore) => void): Promise<CronJob> {
    const id = params.id;
    if (!id) throw new Error(`id is required for ${params.action}`);
    return await this.store.transaction((store) => {
      const job = store.jobs.find((candidate) => candidate.id === id);
      if (!job || !isAccessible(job, owner) || (params.scope && jobScope(job) !== params.scope)) throw notFound(id);
      update(job, store);
      job.updatedAt = this.now().toISOString();
      return { ...job };
    });
  }

  private async upsert(params: CronCommandParams, caller: CronCaller, owner: Owner): Promise<CronJob> {
    // Planned on a copy first, so that a refusal leaves the job and its instructions as they were.
    const planned = this.plan(await this.store.load(), params, caller, owner);
    const promptFile = params.promptMarkdown ? await writeCronPrompt(this.cronDir, planned.id, params.promptMarkdown) : planned.promptFile;
    return await this.store.transaction((store) => {
      const job = { ...this.plan(store, { ...params, id: planned.id }, caller, owner), promptFile };
      const index = store.jobs.findIndex((candidate) => candidate.id === job.id);
      if (index === -1) store.jobs.push(job);
      else store.jobs[index] = job;
      return { ...job };
    });
  }

  private plan(store: CronStore, params: CronCommandParams, caller: CronCaller, owner: Owner): CronJob {
    const { id, existing } = locate(store, params, owner);
    const before: Partial<CronJob> = existing ?? {};
    const name = params.name ?? before.name;
    if (!name) throw new Error("name is required for upsert");
    if (!params.promptMarkdown && !existing) throw new Error("promptMarkdown is required for new cron jobs");
    const timing = timingOf(params, before);
    const scope = existing ? jobScope(existing) : params.scope ?? "user";
    const now = this.now();
    const job: CronJob = {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "local", createdAt: now.toISOString(), running: false, promptFile: "", cwd: caller.cwd, enabled: true,
      ...(existing ?? ownerFields(scope, owner)), id, name, scope, kind: timing.kind, once: timing.once, updatedAt: now.toISOString(),
    };
    if (params.cwd !== undefined) job.cwd = params.cwd;
    if (params.enabled !== undefined) job.enabled = params.enabled;
    setOrDelete(job, { schedule: timing.schedule, runAt: timing.runAt, model: modelOf(params, before, scope), ...guardOf(params, before) });
    // What the last check found compares only with the same command in the same mode.
    if (job.guard !== before.guard || guardMode(job) !== guardMode(before)) for (const field of GUARD_STATE) delete job[field];
    setOrDelete(job, job.enabled ? { disabledReason: undefined, completedAt: undefined, nextRunAt: firstRun(job, now) } : { nextRunAt: undefined });
    return job;
  }

  private async format(title: string, jobs: CronJob[], params: CronCommandParams, historical: boolean): Promise<string> {
    const texts = await Promise.all(jobs.map(async (job) => formatJob(job, historical, params.includePrompt ? await this.promptOf(job, historical) : undefined)));
    return [title, "", ...texts].join("\n");
  }

  private async promptOf(job: CronJob, historical: boolean): Promise<string | undefined> {
    const read = (file: string | undefined): Promise<string | undefined> => (file ? readFile(file, "utf8").catch(() => undefined) : Promise.resolve(undefined));
    return (historical ? await read(job.lastRunPromptFile) : undefined) ?? await read(join(this.cronDir, "prompts", `${job.id}.md`));
  }
}

const notFound = (id: string): Error => new Error(`Cron job not found in the current accessible scope: ${id}`);

/** The job a command means, or the id a new one gets. */
function locate(store: CronStore, params: CronCommandParams, owner: Owner): { id: string; existing: CronJob | undefined } {
  const requested = params.id ? store.jobs.find((job) => job.id === params.id) : undefined;
  if (params.action === "update" && !requested) throw notFound(params.id ?? "");
  const label = params.name ?? requested?.name ?? params.id;
  if (!label) throw new Error("name is required for upsert");
  const id = requested?.id ?? allocateId(store, label, params.id);
  const existing = requested ?? store.jobs.find((job) => job.id === id);
  if (existing && !isAccessible(existing, owner)) throw notFound(params.id ?? id);
  if (existing && params.scope && jobScope(existing) !== params.scope) throw new Error("Changing a cron job scope is not supported. Create a new job in the target scope.");
  return { id, existing };
}

function timingOf(params: CronCommandParams, before: Partial<CronJob>): { kind: CronJob["kind"]; once: boolean; schedule?: string; runAt?: string } {
  const kind = params.kind ?? before.kind ?? "cron";
  if (kind !== "cron") {
    const runAt = params.runAt ?? before.runAt;
    if (!runAt || Number.isNaN(Date.parse(runAt))) throw new Error(`Invalid runAt timestamp: ${runAt}`);
    return { kind, once: true, runAt: new Date(runAt).toISOString() };
  }
  const schedule = params.schedule ?? before.schedule;
  if (!schedule) throw new Error("cron job requires schedule");
  const problem = cronRuleError(schedule);
  if (problem) throw new Error(`Invalid cron expression: ${problem}`);
  return { kind, once: params.once ?? before.once ?? false, schedule };
}

function guardOf(params: CronCommandParams, before: Partial<CronJob>): Record<"guard" | "guardMode" | "guardTimeoutMs", string | number | undefined> {
  const guard = params.guard === undefined ? before.guard : params.guard.trim();
  if (guard) return { guard, guardMode: params.guardMode ?? before.guardMode, guardTimeoutMs: params.guardTimeoutMs ?? before.guardTimeoutMs };
  if (params.guardMode || params.guardTimeoutMs) throw new Error("--guard-mode and --guard-timeout require a guard. Pass --guard '<cmd>'.");
  return { guard: undefined, guardMode: undefined, guardTimeoutMs: undefined };
}

function modelOf(params: CronCommandParams, before: Partial<CronJob>, scope: CronJob["scope"]): string | undefined {
  if (params.model && !params.model.trim()) throw new Error('--model must not be blank. Pass a model id, or "" to clear it.');
  const model = params.model === undefined ? before.model : params.model.trim() || undefined;
  if (model && scope === "session") throw new Error("--model is not supported for --scope session. Session jobs use the session's own model.");
  return model;
}

function setOrDelete(job: CronJob, fields: { [Key in keyof CronJob]?: unknown }): void {
  Object.assign(job, fields);
  for (const [name, value] of Object.entries(fields)) if (value === undefined) delete job[name as keyof CronJob];
}

function allocateId(store: CronStore, name: string, requested: string | undefined): string {
  const base = (requested || name).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "") || "cron-job";
  assertCronJobId(base);
  const active = new Set(store.jobs.map((job) => job.id));
  const finished = new Set(store.history.map((job) => job.id));
  if (!active.has(base) && !finished.has(base)) return base;
  if (requested) {
    if (!active.has(base)) throw new Error(`Cron job id "${base}" is reserved by history. Choose another id.`);
    return base;
  }
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!active.has(candidate) && !finished.has(candidate)) return candidate;
  }
  throw new Error(`Could not allocate unique cron job id for "${name}"`);
}

function ownerFields(scope: NonNullable<CronJob["scope"]>, owner: Owner): Partial<CronJob> {
  if (scope === "user") return {};
  if (scope === "project") return { projectId: owner.projectId() };
  if (!owner.session) throw new Error("session scope requires a persisted current Pi session");
  return { sessionId: owner.session.id, sessionFile: owner.session.file };
}

function isAccessible(job: CronJob, owner: Owner): boolean {
  const scope = jobScope(job);
  if (scope === "user") return true;
  if (scope === "project") return job.projectId === owner.projectId();
  return owner.session !== undefined && job.sessionId === owner.session.id && job.sessionFile !== undefined && folderKey(job.sessionFile) === folderKey(owner.session.file);
}

async function ownerOf(caller: CronCaller): Promise<Owner> {
  let projectId: string | undefined;
  const session = await persistedSession(caller);
  return { projectId: () => (projectId ??= projectIdOf(caller.cwd)), ...(session ? { session } : {}) };
}

/** Pi writes a session's file with the first answer; before that there is nothing to deliver to. */
async function persistedSession({ sessionId, sessionFile }: CronCaller): Promise<Owner["session"]> {
  if (!sessionId || !sessionFile) return undefined;
  try {
    const file = await realpath(sessionFile);
    const header = JSON.parse((await readFile(file, "utf8")).split("\n", 1)[0] ?? "") as { type?: unknown; id?: unknown };
    return header.type === "session" && header.id === sessionId ? { id: sessionId, file } : undefined;
  } catch {
    return undefined;
  }
}

/** The extension's id of a project: its `origin`, else its first commit, else its folder. */
function projectIdOf(cwd: string): string {
  const git = (...args: string[]): string | undefined => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const remote = git("remote", "get-url", "origin");
  if (remote) return normalizeRemote(remote);
  const root = git("rev-list", "--max-parents=0", "HEAD")?.split("\n")[0]?.trim();
  return root ? `commit-${root.slice(0, 8)}` : `local-${createHash("sha256").update(cwd).digest("hex").slice(0, 8)}`;
}

export function normalizeRemote(url: string): string {
  const ssh = /^[\w-]+@([\w.-]+):(.*)/.exec(url.trim());
  return (ssh ? `${ssh[1]}/${ssh[2]}` : url.trim())
    .replace(/^https?:\/\//, "").replace(/^ssh:\/\//, "").replace(/\.git$/, "").replace(/\/+$/, "").replace(/^[\w-]+@/, "")
    .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
}

function statusText(job: CronJob, historical: boolean): string {
  if (historical) return job.lastDeliveryOutcome ? `📚 delivery ${job.lastDeliveryOutcome}` : `📚 archived attempt${job.lastExitCode === undefined ? "" : ` · exit ${job.lastExitCode}`}`;
  if (job.running) return "🔄 running";
  if (job.enabled) return job.once ? "✅ active · once" : "✅ active";
  return `⏸ disabled${job.disabledReason ? ` · ${job.disabledReason}` : ""}`;
}

function formatJob(job: CronJob, historical = false, prompt?: string): string {
  const line = (name: string, value: string | undefined): string[] => (value ? [`  ${name}: ${value}`] : []);
  const guardExit = job.lastGuardExit === undefined ? "no exit code" : `exit ${job.lastGuardExit}`;
  return [
    `- **${job.id}** — ${job.name}`,
    `  status: ${statusText(job, historical)}`,
    `  scope: ${jobScope(job)}`,
    ...line("projectId", job.projectId), ...line("sessionId", job.sessionId), ...line("sessionFile", job.sessionFile),
    `  kind: ${job.kind}${job.once ? " · once" : ""}`,
    `  schedule: ${(job.kind === "cron" ? job.schedule : job.runAt) ?? "—"}`,
    `  nextRunAt: ${job.nextRunAt ?? "—"}`,
    `  lastRunAt: ${job.lastRunAt ?? "—"}`,
    `  cwd: ${job.cwd ?? "—"}`,
    `  promptFile: ${job.promptFile}`,
    ...line("model", job.model), ...line("guard", job.guard),
    ...(job.guard ? [`  guardMode: ${job.guardMode ?? "exit"} · timeout ${job.guardTimeoutMs ?? GUARD_DEFAULT_TIMEOUT_MS}ms`] : []),
    ...(job.guard && job.lastGuardAt ? [`  lastGuard: ${job.lastGuardAt} · ${guardExit}${job.lastGuardError ? ` · error: ${job.lastGuardError}` : ""}`] : []),
    ...line("lastRunLog", job.lastRunLog), ...line("lastDeliveryOutcome", job.lastDeliveryOutcome), ...line("lastDeliveryError", job.lastDeliveryError),
    ...(prompt ? ["", "  prompt:", ...prompt.split("\n").map((text) => `    ${text}`)] : []),
  ].join("\n");
}

function runFailure(job: CronJob, text: NoticeText): string | undefined {
  if (job.lastDeliveryOutcome === "failed") return `${text.notDelivered}${job.lastDeliveryError ? `: ${shorten(job.lastDeliveryError)}` : ""}`;
  return jobScope(job) !== "session" && job.lastExitCode !== undefined && job.lastExitCode !== 0 ? text.runFailed(job.lastExitCode) : undefined;
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}
