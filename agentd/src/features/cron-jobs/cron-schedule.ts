/**
 * The times of a job's five-field rule, with the rules of the Cron extension's daemon (`schedule.ts`, `daemon.mjs`): lists, ranges, and
 * steps; day of month and weekday must both match; the computer's time zone counts, not the one stored with the job.
 *
 * Summer time follows the extension too: a time in the hour that is skipped in spring does not exist that day, and in autumn the hour
 * that comes twice counts once. The extension gets the second part by stepping on the local clock, which makes a run that ends inside
 * the repeated hour plan the next one in the past; stepping in real minutes and passing over the repeat gives the same times without that.
 */
const MAX_MINUTES = 60 * 24 * 366 * 5;
const FIELDS: readonly (readonly [min: number, max: number])[] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

function parseField(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const rawPart of field.split(",")) {
    const part = rawPart.trim();
    if (!part) throw new Error(`Empty cron field part in "${field}"`);
    const [range = "", stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number.parseInt(stepText, 10);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid step "${stepText}" in field "${field}"`);
    let [low, high] = [min, max];
    if (range !== "*") {
      const [rawLow = "", rawHigh] = range.split("-");
      low = Number.parseInt(rawLow, 10);
      high = rawHigh === undefined ? low : Number.parseInt(rawHigh, 10);
    }
    if (!Number.isInteger(low) || !Number.isInteger(high)) throw new Error(`Invalid value in field "${field}"`);
    if (low < min || high > max || low > high) throw new Error(`Value out of range in "${field}" (allowed ${min}-${max})`);
    for (let value = low; value <= high; value += step) values.add(value);
  }
  return values;
}

function parseRule(expression: string): Set<number>[] {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) throw new Error(`Invalid cron expression (expected 5 fields): "${expression}"`);
  return FIELDS.map(([min, max], index) => parseField(fields[index]!, min, max));
}

function matches(rule: readonly Set<number>[], date: Date): boolean {
  const values = [date.getMinutes(), date.getHours(), date.getDate(), date.getMonth() + 1, date.getDay()];
  return rule.every((allowed, index) => allowed.has(values[index]!));
}

/** The second time this local minute comes, when the clock was set back. */
function isRepeatedMinute(date: Date): boolean {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()).getTime() !== date.getTime();
}

/** What is wrong with a rule, or nothing. */
export function cronRuleError(expression: string): string | undefined {
  try {
    parseRule(expression);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function matchesCronRule(expression: string, date: Date): boolean {
  return matches(parseRule(expression), date);
}

/** The first time after the minute of `from`. */
export function nextCronRun(expression: string, from: Date): Date {
  const rule = parseRule(expression);
  const start = Math.floor(from.getTime() / 60_000) * 60_000;
  for (let minute = 1; minute <= MAX_MINUTES; minute += 1) {
    const candidate = new Date(start + minute * 60_000);
    if (matches(rule, candidate) && !isRepeatedMinute(candidate)) return candidate;
  }
  throw new Error(`Could not find next run for cron expression: ${expression}`);
}

/** When a new, changed, or enabled job runs next. A one-time job is due at its own time, also when that has passed. */
export function firstRun(job: { kind: string; schedule?: string | undefined; runAt?: string | undefined }, now: Date): string {
  if (job.kind === "cron") {
    if (!job.schedule) throw new Error("Cron job requires schedule");
    return nextCronRun(job.schedule, now).toISOString();
  }
  if (!job.runAt) throw new Error(`${job.kind} job requires runAt`);
  const runAt = new Date(job.runAt);
  if (Number.isNaN(runAt.getTime())) throw new Error(`Invalid runAt: ${job.runAt}`);
  return runAt.toISOString();
}
