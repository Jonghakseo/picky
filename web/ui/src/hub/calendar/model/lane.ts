/** The scheduled jobs of the shown days, kept off the time grid (`PickyCronLane`, `PickyCronLaneMarks`, `PickyCronCalendarLayout`). */
import { t } from "../../../i18n";
import { clock } from "./clock";
import { addDays, startOfDay, type CalendarMode, type Span } from "./days";
import { blockerShortText, groupRuns, isInStreak, isRepeating, jobTitle, orderedJobs, outcomeText, runOutcome, runText, scheduleText, type RunGroup, type RunOutcome } from "./jobs";
import { fires, projectRuns, type Occurrence, type Projection } from "./projection";
import type { CronJob } from "./types";

/** One job, or the one-time jobs together, on one day. */
export interface LaneCell {
  counts: Record<RunOutcome, number>;
  planned: number;
  /** Its check found nothing to do at the times that have passed. */
  isCheckedOnly: boolean;
  /** It ran on a day its rule does not name, usually after the computer slept. */
  isOffSchedule: boolean;
  isBlocked: boolean;
  runs: Occurrence[];
}
export const emptyCell = (): LaneCell => ({ counts: { succeeded: 0, failed: 0, delivered: 0, executed: 0 }, planned: 0, isCheckedOnly: false, isOffSchedule: false, isBlocked: false, runs: [] });
export const ranCount = ({ counts }: LaneCell): number => counts.succeeded + counts.failed + counts.delivered + counts.executed;
export const hasFailed = (cell: LaneCell): boolean => cell.counts.failed > 0 || cell.isBlocked;
const isEmpty = (cell: LaneCell): boolean => ranCount(cell) === 0 && cell.planned === 0 && !cell.isCheckedOnly && !cell.isBlocked;

export interface LaneRow {
  id: string;
  /** Absent on the row of the one-time jobs. */
  job?: CronJob;
  oneTimeCount: number;
  cells: ReadonlyMap<number, LaneCell>;
}
export const rowHasFailed = ({ job, cells }: LaneRow): boolean => job?.blocker !== undefined || [...cells.values()].some(hasFailed);

export interface Lane {
  rows: LaneRow[];
  jobCount: number;
  runCount: number;
  /** Failed runs, and one for each job that cannot run. */
  failureCount: number;
}

function addRun(cell: LaneCell, run: Occurrence): void {
  cell.runs.push(run);
  const outcome = runOutcome(run);
  if (outcome) cell.counts[outcome] += 1;
  else if (run.job.blocker) cell.isBlocked = true;
  else cell.planned += 1;
}

function jobCells(job: CronJob, runs: readonly Occurrence[], days: readonly number[], now: number): Map<number, LaneCell> {
  const cells = new Map(days.map((day) => [day, emptyCell()]));
  for (const run of runs) {
    const cell = cells.get(startOfDay(run.at));
    if (cell) addRun(cell, run);
  }
  for (const [day, cell] of cells) {
    if (isInStreak(job, day, now)) cell.isBlocked = true;
    if (isRepeating(job)) {
      const end = addDays(day, 1);
      if (ranCount(cell) > 0) cell.isOffSchedule = !fires(job, { start: day, end });
      else if (job.hasGuard && job.isEnabled && !job.blocker && day < now) cell.isCheckedOnly = fires(job, { start: Math.max(day, job.createdAt ?? day), end: Math.min(end, now) });
    }
    if (isEmpty(cell)) cells.delete(day);
  }
  return cells;
}

function merged(into: LaneCell, cell: LaneCell): LaneCell {
  const counts = Object.fromEntries(Object.entries(cell.counts).map(([outcome, count]) => [outcome, count + into.counts[outcome as RunOutcome]])) as LaneCell["counts"];
  return { ...into, counts, planned: into.planned + cell.planned, isBlocked: into.isBlocked || cell.isBlocked, runs: [...into.runs, ...cell.runs] };
}

/** `ordered`: the jobs with a run in the period, in the order they are listed. */
export function buildLane(jobs: readonly CronJob[], runs: readonly Occurrence[], ordered: readonly CronJob[], days: readonly number[], now: number): Lane {
  const byJob = new Map<string, Occurrence[]>();
  for (const run of runs) byJob.set(run.job.id, [...(byJob.get(run.job.id) ?? []), run]);
  const listed = [...new Map([...ordered, ...jobs].map((job) => [job.id, job])).values()];
  const repeating: LaneRow[] = [];
  const oneTime = { count: 0, blocked: 0, cells: new Map<number, LaneCell>() };
  for (const job of listed) {
    const cells = jobCells(job, byJob.get(job.id) ?? [], days, now);
    if (cells.size === 0) continue;
    if (isRepeating(job)) repeating.push({ id: `job:${job.id}`, job, oneTimeCount: 0, cells });
    else {
      oneTime.count += 1;
      if (job.blocker) oneTime.blocked += 1;
      for (const [day, cell] of cells) oneTime.cells.set(day, merged(oneTime.cells.get(day) ?? emptyCell(), cell));
    }
  }
  const isBlocked = ({ job }: LaneRow): boolean => job?.blocker !== undefined;
  // The problem is the first row.
  const rows = [...repeating.filter(isBlocked), ...repeating.filter((row) => !isBlocked(row))];
  if (oneTime.count > 0) rows.push({ id: "one-time", oneTimeCount: oneTime.count, cells: oneTime.cells });
  const cells = rows.flatMap((row) => [...row.cells.values()]);
  return {
    rows,
    jobCount: repeating.length + oneTime.count,
    runCount: cells.reduce((sum, cell) => sum + ranCount(cell), 0),
    failureCount: cells.reduce((sum, cell) => sum + cell.counts.failed, 0) + repeating.filter(isBlocked).length + oneTime.blocked,
  };
}

export interface CronLayout extends Projection {
  runsByDay: ReadonlyMap<number, Occurrence[]>;
  groupsByDay: ReadonlyMap<number, RunGroup[]>;
  /** Undefined in the month, which shows failures only. */
  lane?: Lane;
  /** Failed runs of a day, and one for each job that could not run on it. */
  failuresByDay: ReadonlyMap<number, number>;
}

/** The week counts every planned run; the month only marks days. */
const MOST_RUNS = { day: 5_000, week: 5_000, month: 500 } as const;

export function layoutJobs(jobs: readonly CronJob[], mode: CalendarMode, days: readonly number[], period: Span, now: number): CronLayout {
  const projection = projectRuns(jobs, period, now, MOST_RUNS[mode]);
  const runsByDay = new Map<number, Occurrence[]>();
  for (const run of projection.occurrences) {
    const day = startOfDay(run.at);
    runsByDay.set(day, [...(runsByDay.get(day) ?? []), run]);
  }
  const failuresByDay = new Map<number, number>();
  for (const day of days) {
    const failures = (runsByDay.get(day) ?? []).filter((run) => runOutcome(run) === "failed").length + jobs.filter((job) => isInStreak(job, day, now)).length;
    if (failures > 0) failuresByDay.set(day, failures);
  }
  return {
    ...projection, runsByDay, failuresByDay,
    groupsByDay: new Map([...runsByDay].map(([day, runs]) => [day, groupRuns(runs)])),
    ...(mode === "month" ? {} : { lane: buildLane(jobs, projection.occurrences, orderedJobs(projection.occurrences, now), days, now) }),
  };
}

export interface CellCount {
  outcome: RunOutcome;
  count: number;
  /** The number beside the mark; a lone run has none. */
  shown?: number;
}
const COUNT_ORDER: readonly RunOutcome[] = ["failed", "succeeded", "delivered", "executed"];
/** With several kinds every mark has its number, so one completed and two sent are never read as one run. */
export function cellCounts(cell: LaneCell): CellCount[] {
  const present = COUNT_ORDER.filter((outcome) => cell.counts[outcome] > 0);
  const several = present.length > 1 || cell.planned > 0;
  return present.map((outcome) => ({ outcome, count: cell.counts[outcome], ...(several || cell.counts[outcome] > 1 ? { shown: cell.counts[outcome] } : {}) }));
}
/** The dozens of a job that runs every few minutes say nothing; only a few are counted. */
export const plannedNumber = ({ planned }: LaneCell): number | undefined => (planned >= 2 && planned <= 9 ? planned : undefined);

export const rowTitle = ({ job, oneTimeCount }: LaneRow): string => (job ? jobTitle(job) : t("hub.calendar.lane.oneTime", oneTimeCount));
export const rowSubtitle = ({ job }: LaneRow): string => (job?.blocker ? blockerShortText(job.blocker) : job ? scheduleText(job) : t("hub.calendar.once"));

const countTexts = (cell: LaneCell): string[] => [
  ...cellCounts(cell).map(({ outcome, count }) => `${outcomeText(outcome)} ${count}`),
  ...(cell.planned > 0 ? [`${t("hub.calendar.scheduled")} ${cell.planned}`] : []),
];

/** The cell in words: `Completed 2, Scheduled 1`. */
export function cellText(cell: LaneCell): string {
  return [
    ...(cell.isBlocked ? [t("hub.calendar.blocked")] : []), ...countTexts(cell),
    ...(cell.isOffSchedule ? [t("hub.calendar.lane.offSchedule.help")] : []),
    ...(cell.isCheckedOnly && ranCount(cell) === 0 ? [t("hub.calendar.lane.checkedOnly.help")] : []),
  ].join(", ");
}

const MOST_LISTED = 3;
/** A job's day in one line: each time while there are few, otherwise the first and the last with the counts. */
export function daySummary(cell: LaneCell): string {
  const sorted = [...cell.runs].sort((one, other) => one.at - other.at);
  if (sorted.length > 0 && sorted.length <= MOST_LISTED) {
    return [...sorted.map((run) => `${clock(run.at)} ${runText(run)}`), ...(cell.isOffSchedule ? [t("hub.calendar.lane.offSchedule")] : [])].join(" \u00b7 ");
  }
  const ran = sorted.filter(({ kind }) => kind === "actual");
  const [first, last] = [ran[0], ran.at(-1)];
  const parts = [...(first && last ? [first === last ? clock(first.at) : `${clock(first.at)}\u2013${clock(last.at)}`] : []), ...countTexts(cell)];
  if (parts.length > 0) return parts.join(" \u00b7 ");
  return cell.isCheckedOnly ? t("hub.calendar.lane.checkedOnly.help") : cell.isBlocked ? t("hub.calendar.blocked") : "";
}
