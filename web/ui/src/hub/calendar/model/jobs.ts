/** How the calendar speaks about Cron's jobs and their runs (`PickyCronCalendarPresentation`, `PickyCronJobNaming`, `PickyCronBlockerPresentation`). */
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { clock, dateFormat } from "./clock";
import { startOfDay } from "./days";
import { storedNextRun, type Occurrence } from "./projection";
import type { CronJob, CronPackage, JobBlocker } from "./types";

/** A name written for the scheduler and not for a person: `pr-group-hourly-check`. */
const isIdentifier = (name: string): boolean => !/\s/.test(name) && /[-_]/.test(name);
export const jobTitle = ({ name, promptTitle }: Pick<CronJob, "name" | "promptTitle">): string => (isIdentifier(name) ? (promptTitle ?? name.replace(/[-_]/g, " ")) : name);

export const isRepeating = ({ schedule, once }: CronJob): boolean => schedule !== undefined && !once;

/**
 * How a recorded run ended. `delivered`: its instructions went to a conversation, where the result is. `executed`: its log kept no
 * exit code, which is never reported as a success.
 */
export type RunOutcome = "succeeded" | "failed" | "delivered" | "executed";
export function runOutcome({ kind, execution, job }: Occurrence): RunOutcome | undefined {
  if (kind !== "actual") return undefined;
  if (execution?.exitCode !== undefined) return execution.exitCode === 0 ? "succeeded" : "failed";
  return job.session ? "delivered" : "executed";
}

export type JobTone = "success" | "danger" | "action" | "secondary" | "tertiary";
export const OUTCOME_ICON: Record<RunOutcome, SymbolName> = { succeeded: "checkmark.circle.fill", failed: "xmark.octagon.fill", delivered: "arrow.turn.down.right", executed: "clock.arrow.circlepath" };
export const OUTCOME_TONE: Record<RunOutcome, JobTone> = { succeeded: "success", failed: "danger", delivered: "action", executed: "tertiary" };
export function outcomeText(outcome: RunOutcome): string {
  switch (outcome) {
    case "succeeded": return t("hub.calendar.succeeded");
    case "failed": return t("hub.calendar.failed");
    case "delivered": return t("hub.calendar.lane.delivered");
    case "executed": return t("hub.calendar.executed");
  }
}

export function runText(run: Occurrence): string {
  const outcome = runOutcome(run);
  return outcome ? outcomeText(outcome) : t(run.job.blocker ? "hub.calendar.blocked" : "hub.calendar.scheduled");
}
export function runIcon(run: Occurrence): SymbolName {
  const outcome = runOutcome(run);
  return outcome ? OUTCOME_ICON[outcome] : run.job.blocker ? "exclamationmark.triangle" : "circle";
}
export function runTone(run: Occurrence): JobTone {
  if (run.kind !== "actual" && run.job.blocker) return "danger";
  const outcome = runOutcome(run);
  return outcome && outcome !== "executed" ? OUTCOME_TONE[outcome] : run.kind === "next" ? "action" : "secondary";
}

/** The agenda's mark and words: it also tells a time Cron wrote down from one worked out from the rule. */
export function agendaIcon({ kind, execution }: Occurrence): SymbolName {
  if (kind !== "actual") return kind === "next" ? "clock" : "repeat";
  if (execution?.exitCode === undefined) return "clock.arrow.circlepath";
  return execution.exitCode === 0 ? "checkmark.circle.fill" : "exclamationmark.circle.fill";
}
export function agendaText({ kind, execution }: Occurrence): string {
  if (kind !== "actual") return t(kind === "next" ? "hub.calendar.scheduled" : "hub.calendar.estimated");
  if (execution?.exitCode === undefined) return t("hub.calendar.executed");
  return t(execution.exitCode === 0 ? "hub.calendar.succeeded" : "hub.calendar.failed");
}

export interface RunGroup {
  first: Occurrence;
  runs: Occurrence[];
}
/** A day's runs of one job as one line for each way they ended, so a failure is never behind earlier successes. */
export function groupRuns(runs: readonly Occurrence[]): RunGroup[] {
  const groups = new Map<string, Occurrence[]>();
  for (const run of runs) {
    const code = run.kind === "actual" ? run.execution?.exitCode : undefined;
    const key = `${run.job.id}:${run.kind}:${code === undefined ? "unknown" : code === 0 ? "success" : "failure"}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  return [...groups.values()].map((items) => items.sort((one, other) => one.at - other.at)).map((sorted) => ({ first: sorted[0]!, runs: sorted }))
    .sort((one, other) => one.first.at - other.first.at || (one.first.id < other.first.id ? -1 : 1));
}

const names = new Intl.Collator(undefined, { sensitivity: "accent" });

interface RowOrder {
  job: CronJob;
  isPending: boolean;
  planned?: number;
  lastRun?: number;
}
function rowOrder(job: CronJob, runs: readonly Occurrence[], now: number): RowOrder {
  const planned = runs.filter(({ kind }) => kind !== "actual").map(({ at }) => at);
  const stored = storedNextRun(job);
  // A stored time in the past is stale: the next one still ahead says when the job is really due.
  const due = (stored !== undefined && stored >= now ? stored : undefined) ?? planned.find((at) => at >= now) ?? stored ?? planned[0];
  const ran = [...runs.filter(({ kind }) => kind === "actual").map(({ at }) => at), job.lastRunAt ?? job.completedAt].filter((at) => at !== undefined);
  return { job, isPending: job.status === "running" || (job.isEnabled && job.status !== "completed"), ...(due === undefined ? {} : { planned: due }), ...(ran.length > 0 ? { lastRun: Math.max(...ran) } : {}) };
}
function compareRows(one: RowOrder, other: RowOrder): number {
  const first = (test: (order: RowOrder) => boolean): number => Number(test(other)) - Number(test(one));
  return first(({ job }) => job.blocker !== undefined)
    || first(({ job }) => job.status === "running")
    || first(({ isPending }) => isPending)
    || (one.isPending ? (one.planned ?? Infinity) - (other.planned ?? Infinity) || 0 : 0)
    || (other.lastRun ?? -Infinity) - (one.lastRun ?? -Infinity) || 0
    || names.compare(one.job.name, other.job.name)
    || (one.job.id < other.job.id ? -1 : 1);
}

/**
 * The jobs with a run in the period: repeating ones first, and in each part those that cannot run, then running ones, then pending
 * ones by their next run, then finished ones by their last.
 */
export function orderedJobs(runs: readonly Occurrence[], now: number): CronJob[] {
  const byJob = new Map<string, Occurrence[]>();
  for (const run of runs) byJob.set(run.job.id, [...(byJob.get(run.job.id) ?? []), run]);
  const jobs = [...byJob.values()].map((own) => rowOrder(own[0]!.job, own, now)).sort(compareRows).map(({ job }) => job);
  return [...jobs.filter(isRepeating), ...jobs.filter((job) => !isRepeating(job))];
}

/** A rule in words, with its times as the calendar writes them. Cron's own syntax only shows in the details. */
export function scheduleText({ schedule, once }: Pick<CronJob, "schedule" | "once">): string {
  if (schedule === undefined || once) return t("hub.calendar.once");
  const custom = t("hub.calendar.customSchedule");
  const [minute, hour, day, month, weekday, ...more] = schedule.trim().split(/\s+/);
  if (weekday === undefined || more.length > 0) return custom;
  const isAnyHour = [hour, day, month, weekday].every((part) => part === "*");
  if (minute === "*" && isAnyHour) return t("hub.calendar.everyMinute");
  const step = /^\*\/(\d+)$/.exec(minute!)?.[1];
  if (step !== undefined && isAnyHour && Number(step) >= 1 && Number(step) <= 59) return t("hub.calendar.everyMinutes", Number(step));
  const isNumber = (text: string, most: number): boolean => /^\d+$/.test(text) && Number(text) <= most;
  if (!isNumber(minute!, 59) || day !== "*" || month !== "*") return custom;
  if (isAnyHour) return t("hub.calendar.hourlyAt", Number(minute));
  const hours = hour!.split(",");
  if (!hours.every((text) => isNumber(text, 23))) return custom;
  const times = hours.map((text) => clock(new Date().setHours(Number(text), Number(minute), 0, 0))).join(", ");
  switch (weekday) {
    case "*": return t("hub.calendar.dailyAt", times);
    case "1-5": return t("hub.calendar.weekdaysAt", times);
    case "0,6": case "6,0": return t("hub.calendar.weekendsAt", times);
    default: return custom;
  }
}

const momentText = (at: number): string => dateFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
export const blockerText = ({ reason }: JobBlocker): string => t(reason === "missingFolder" ? "hub.calendar.blocked.missingFolder" : "hub.calendar.blocked.failingGuard");
export function blockerShortText({ reason, streak }: JobBlocker): string {
  const text = t(reason === "missingFolder" ? "hub.calendar.blocked.short.missingFolder" : "hub.calendar.blocked.short.failingGuard");
  return streak > 0 ? `${text} \u00b7 ${t("hub.calendar.blocked.streakCount", streak)}` : text;
}
/** "Failing since Oct 28, 1:10 PM \u00b7 311 in a row \u00b7 Last checked ... \u00b7 No runs recorded". */
export function blockerSummary({ blocker, lastRunAt, executions }: CronJob): string {
  if (!blocker) return "";
  const { streak, since, lastCheck } = blocker;
  return [
    streak > 0 && (since === undefined ? t("hub.calendar.blocked.streakCount", streak) : t("hub.calendar.blocked.streak", momentText(since), streak)),
    lastCheck !== undefined && t("hub.calendar.blocked.lastCheck", momentText(lastCheck)),
    lastRunAt === undefined && executions.length === 0 && t("hub.calendar.blocked.noRuns"),
  ].filter(Boolean).join(" \u00b7 ");
}

export type SetupLine = { kind: "failed"; error: string } | { kind: "duplicate"; paths: readonly string[]; canRemove: boolean } | { kind: "settingUp" };
/** While Cron is missing. The daemon installs it by itself, so there is something to press only after that failed. */
export function setupLine({ error, isBusy, conflicts, canRemoveConflicts }: CronPackage): SetupLine {
  if (error !== undefined) return { kind: "failed", error };
  return !isBusy && conflicts.length > 0 ? { kind: "duplicate", paths: conflicts, canRemove: canRemoveConflicts } : { kind: "settingUp" };
}

/** The days a job has been failing before it could run, which leave no run of their own. */
export const isInStreak = ({ blocker }: CronJob, day: number, now: number): boolean => blocker?.since !== undefined && day >= startOfDay(blocker.since) && day <= startOfDay(now);
