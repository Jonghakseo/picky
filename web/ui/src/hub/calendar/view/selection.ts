/** What the calendar's details show, and how the arrow keys walk through it (`PickyHubCronCalendarView`, "Selection"). */
import { refOf, type CalendarItem } from "../model/items";
import type { Occurrence } from "../model/projection";
import type { CronJob } from "../model/types";

/** `runIds`: only these runs of the day, without its meetings. */
export type Selection =
  | { kind: "item"; id: string; ref?: string }
  | { kind: "run"; run: Occurrence }
  | { kind: "day"; day: number; runIds?: ReadonlySet<string> };

export const selectItem = (item: CalendarItem): Selection => {
  const ref = refOf(item);
  return { kind: "item", id: item.id, ...(ref === undefined ? {} : { ref }) };
};

/** A single run opens by itself, several as a list. */
export const selectRuns = (day: number, runs: readonly Occurrence[]): Selection => (runs.length === 1 ? { kind: "run", run: runs[0]! } : { kind: "day", day, runIds: new Set(runs.map(({ id }) => id)) });

/** A meeting planned from an event takes its place under another id, and the details follow it. */
export function selectedItem(selection: Selection | undefined, items: readonly CalendarItem[]): CalendarItem | undefined {
  if (selection?.kind !== "item") return undefined;
  return items.find(({ id }) => id === selection.id) ?? (selection.ref === undefined ? undefined : items.find((item) => refOf(item) === selection.ref));
}

const runsOf = (jobId: string, runs: readonly Occurrence[]): Occurrence[] => runs.filter(({ job }) => job.id === jobId);

/** A job's last run so far, else its next one, else the job without a run in the period. */
export function runOfJob(job: CronJob, runs: readonly Occurrence[], now: number): Occurrence {
  const own = runsOf(job.id, runs);
  return own.filter((run) => run.kind === "actual" && run.at <= now).at(-1) ?? own[0] ?? { id: `${job.id}:job`, job, at: job.nextRunAt ?? now, kind: "next" };
}

/** The same run in newer data. Undefined when its job is gone. */
export function currentRun(run: Occurrence, runs: readonly Occurrence[], jobs: readonly CronJob[]): Occurrence | undefined {
  const job = jobs.find(({ id }) => id === run.job.id);
  return runs.find(({ id }) => id === run.id) ?? (job && { ...run, job });
}

export interface Shown {
  items: readonly CalendarItem[];
  runs: readonly Occurrence[];
  jobs: readonly CronJob[];
}

/** What is left of a selection in newer data: details of something that is gone close. */
export function reconciled(selection: Selection | undefined, { items, runs, jobs }: Shown): Selection | undefined {
  switch (selection?.kind) {
    case "item": return selectedItem(selection, items) ? selection : undefined;
    case "run": return currentRun(selection.run, runs, jobs) ? selection : undefined;
    case "day": return selection.runIds && !runs.some(({ id }) => selection.runIds!.has(id)) ? undefined : selection;
    default: return undefined;
  }
}

/** The selection before or after: the period's items, or the runs of the job. Undefined past either end. */
export function stepped(selection: Selection | undefined, { items, runs }: Shown, by: 1 | -1): Selection | undefined {
  const item = selectedItem(selection, items);
  if (item) {
    const next = items[items.indexOf(item) + by];
    return next && selectItem(next);
  }
  if (selection?.kind !== "run") return undefined;
  const own = runsOf(selection.run.job.id, runs);
  const at = own.findIndex(({ id }) => id === selection.run.id);
  const next = at < 0 ? undefined : own[at + by];
  return next && { kind: "run", run: next };
}
export const canStep = (selection: Selection | undefined, shown: Shown): boolean => stepped(selection, shown, 1) !== undefined || stepped(selection, shown, -1) !== undefined;
