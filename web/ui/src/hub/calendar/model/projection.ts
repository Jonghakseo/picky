/**
 * When Cron's jobs ran and will run (`PickyCronCalendarProjection`). The past holds only recorded runs. The computer's own time
 * zone counts, not the one stored with the job, because that is what Cron's scheduler reads.
 */
import { addDays, startOfDay, type Span } from "./days";
import type { CronJob, JobExecution } from "./types";

export type OccurrenceKind = "actual" | "next" | "projected";
/** One run. `next` is the time Cron has written down; `projected` ones are worked out from the rule. */
export interface Occurrence {
  id: string;
  job: CronJob;
  at: number;
  kind: OccurrenceKind;
  execution?: JobExecution;
}

const occurrence = (job: CronJob, at: number, kind: OccurrenceKind, execution?: JobExecution): Occurrence => ({ id: `${job.id}:${kind}:${at}`, job, at, kind, ...(execution ? { execution } : {}) });

export interface Projection {
  occurrences: Occurrence[];
  /** Some runs of the period were left out. */
  isTruncated: boolean;
  /** Jobs whose rule Picky cannot read. */
  unsupported: ReadonlySet<string>;
}

/** The most days a rule without a match is followed. */
const MOST_DAYS = 3_660;
const MOST_OCCURRENCES = 10_000;

/** One field of a rule: lists, ranges and steps of numbers. Undefined for anything else, such as `MON`. */
function field(text: string, least: number, most: number): number[] | undefined {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return undefined;
    const [, all, low, high, by] = match;
    const step = by === undefined ? 1 : Number(by);
    const from = all ? least : Number(low);
    const to = all ? most : Number(high ?? low);
    if (step < 1 || from < least || to > most || from > to) return undefined;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((one, other) => one - other);
}

interface Rule {
  minutes: number[];
  hours: number[];
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
}

/** Five fields. Day of month and weekday must both match. */
function parseRule(expression: string): Rule | undefined {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return undefined;
  const [minutes, hours, days, months, weekdays] = [field(parts[0]!, 0, 59), field(parts[1]!, 0, 23), field(parts[2]!, 1, 31), field(parts[3]!, 1, 12), field(parts[4]!, 0, 6)];
  if (!minutes || !hours || !days || !months || !weekdays) return undefined;
  return { minutes, hours, days: new Set(days), months: new Set(months), weekdays: new Set(weekdays) };
}

/** Walks a rule's times after `after`, one at a time. */
class Recurrence {
  /** It gave up before the end of the period. */
  hitDayLimit = false;
  private slot = 0;
  private walked = 0;
  private day: number;

  constructor(private readonly rule: Rule, private readonly after: number, private readonly period: Span) {
    this.day = startOfDay(Math.max(period.start, after));
  }

  next(): number | undefined {
    const { rule, period, after } = this;
    while (this.day < period.end && this.walked < MOST_DAYS) {
      const date = new Date(this.day);
      if (rule.days.has(date.getDate()) && rule.months.has(date.getMonth() + 1) && rule.weekdays.has(date.getDay())) {
        while (this.slot < rule.hours.length * rule.minutes.length) {
          const hour = rule.hours[Math.floor(this.slot / rule.minutes.length)]!;
          const minute = rule.minutes[this.slot % rule.minutes.length]!;
          this.slot += 1;
          // An hour that spring skips comes back as another one and does not run; one that autumn repeats is the first of the two.
          const time = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
          const at = time.getTime();
          if (time.getHours() === hour && time.getMinutes() === minute && at > after && at >= period.start && at < period.end) return at;
        }
      }
      this.day = addDays(this.day, 1);
      this.walked += 1;
      this.slot = 0;
    }
    this.hitDayLimit = this.day < period.end;
    return undefined;
  }
}

/** A one-time job's own time, which counts until Cron has written down the next run. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;
export function storedNextRun({ nextRunAt, schedule, runAtText }: CronJob): number | undefined {
  return nextRunAt ?? (schedule === undefined && runAtText !== undefined && ISO_TIME.test(runAtText) ? Date.parse(runAtText) : undefined);
}

/** The recorded runs, and the last one when its log is gone. */
function recordedRuns(job: CronJob): JobExecution[] {
  const latest = job.lastRunStartedAt ?? job.lastRunAt ?? job.completedAt;
  const isMissing = latest !== undefined && !job.executions.some(({ at }) => at === latest);
  const runs = [...job.executions, ...(isMissing ? [{ at: latest, ...(job.lastExitCode === undefined ? {} : { exitCode: job.lastExitCode }) }] : [])];
  return runs.filter(({ at }, index) => runs.findIndex((run) => run.at === at) === index);
}

const byText = (one: string, other: string): number => (one < other ? -1 : one > other ? 1 : 0);
const chronological = (one: Occurrence, other: Occurrence): number => one.at - other.at || byText(one.job.id, other.job.id) || byText(one.kind, other.kind);

const RANK: Record<OccurrenceKind, number> = { next: 0, actual: 1, projected: 2 };
/** What stays when there is no room for all: each job's next run, then the newest recorded runs, then the soonest worked out ones. */
function urgency(one: Occurrence, other: Occurrence): number {
  if (one.kind !== other.kind) return RANK[one.kind] - RANK[other.kind];
  return (one.kind === "actual" ? other.at - one.at : 0) || chronological(one, other);
}

export function projectRuns(jobs: readonly CronJob[], period: Span, now: number, limit = 500): Projection {
  const cap = Math.max(0, Math.min(limit, MOST_OCCURRENCES));
  const isShown = (at: number): boolean => at >= period.start && at < period.end;
  const unsupported = new Set<string>();
  const fixed: Occurrence[] = [];
  const cursors: { head: Occurrence; cursor: Recurrence }[] = [];
  let isTruncated = false;
  for (const job of jobs) {
    fixed.push(...recordedRuns(job).filter(({ at }) => isShown(at)).map((run) => occurrence(job, run.at, "actual", run)));
    if (!job.isEnabled) continue;
    const next = storedNextRun(job);
    if (next !== undefined && isShown(next) && next !== job.lastRunAt) fixed.push(occurrence(job, next, "next"));
    if (job.schedule === undefined) continue;
    const rule = parseRule(job.schedule);
    if (!rule) {
      unsupported.add(job.id);
      continue;
    }
    if (job.once) continue;
    const cursor = new Recurrence(rule, Math.max(now, next ?? now), period);
    const at = cursor.next();
    if (at !== undefined) cursors.push({ head: occurrence(job, at, "projected"), cursor });
    isTruncated ||= cursor.hitDayLimit;
  }
  fixed.sort(urgency);
  const kept = fixed.slice(0, cap);
  // One waiting run for each rule, so a rule that runs every minute does not work out more times than are shown.
  while (kept.length < cap && cursors.length > 0) {
    const first = cursors.reduce((best, candidate) => (chronological(candidate.head, best.head) < 0 ? candidate : best));
    kept.push(first.head);
    const at = first.cursor.next();
    isTruncated ||= first.cursor.hitDayLimit;
    if (at === undefined) cursors.splice(cursors.indexOf(first), 1);
    else first.head = occurrence(first.head.job, at, "projected");
  }
  return { occurrences: kept.sort(chronological), isTruncated: isTruncated || fixed.length > cap || cursors.length > 0, unsupported };
}

/** Whether a repeating job's rule has a time in the span. */
export function fires({ schedule, once }: CronJob, span: Span): boolean {
  const rule = schedule === undefined || once ? undefined : parseRule(schedule);
  return rule !== undefined && span.end > span.start && new Recurrence(rule, span.start - 1, span).next() !== undefined;
}
