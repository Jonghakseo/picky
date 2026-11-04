/**
 * Time input for `picky alarm-*`. The CLI runs on the same Mac as Picky, so local wall-clock
 * times are resolved here, in the caller's time zone, and sent to the daemon as absolute
 * timestamps. A time that already passed is an error rather than "tomorrow", so a typo such
 * as 06:00 for 18:00 never sets an alarm silently half a day off.
 */

export class AlarmTimeError extends Error {}

const DURATION_PATTERN = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/i;

/** `10m`, `90m`, `1h`, `1h30m`. Returns milliseconds. */
export function parseAlarmDuration(input: string): number {
  const text = input.trim();
  const match = DURATION_PATTERN.exec(text);
  if (!text || !match || (match[1] === undefined && match[2] === undefined)) {
    throw new AlarmTimeError(`Invalid duration "${input}". Use minutes or hours, such as 10m, 1h, or 1h30m`);
  }
  const ms = (Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 60_000;
  if (ms <= 0) throw new AlarmTimeError("The duration must be at least one minute");
  return ms;
}

const CLOCK_PATTERN = /^(\d{1,2}):(\d{2})$/;
const LOCAL_DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/;
const OFFSET_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * `18:20` (today, local), `2026-10-23 09:30` (local), or an ISO timestamp with an offset.
 * Throws when the time is invalid or not in the future, unless `allowPast` is set (meeting
 * commands name events that already happened, such as the call someone just left).
 */
export function parseAlarmAt(input: string, now: Date = new Date(), options: { allowPast?: boolean } = {}): Date {
  const text = input.trim();
  let result: Date | undefined;
  const clock = CLOCK_PATTERN.exec(text);
  const local = LOCAL_DATE_TIME_PATTERN.exec(text);
  if (clock) {
    const [hours, minutes] = [Number(clock[1]), Number(clock[2])];
    assertClock(hours, minutes, input);
    result = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    if (result.getTime() <= now.getTime() && !options.allowPast) {
      throw new AlarmTimeError(`${text} has already passed today. To set it for another day, pass --at "YYYY-MM-DD HH:MM"`);
    }
    return result;
  }
  if (local) {
    const [year, month, day, hours, minutes] = local.slice(1).map(Number) as [number, number, number, number, number];
    assertClock(hours, minutes, input);
    result = new Date(year, month - 1, day, hours, minutes, 0, 0);
    if (result.getFullYear() !== year || result.getMonth() !== month - 1 || result.getDate() !== day) {
      throw new AlarmTimeError(`Invalid date "${input}"`);
    }
  } else if (OFFSET_PATTERN.test(text) && !Number.isNaN(Date.parse(text))) {
    result = new Date(Date.parse(text));
  }
  if (!result) {
    throw new AlarmTimeError(`Invalid time "${input}". Use HH:MM (today), "YYYY-MM-DD HH:MM", or an ISO timestamp with an offset`);
  }
  if (result.getTime() <= now.getTime() && !options.allowPast) throw new AlarmTimeError(`${text} has already passed`);
  return result;
}

function assertClock(hours: number, minutes: number, input: string): void {
  if (hours > 23 || minutes > 59) throw new AlarmTimeError(`Invalid time "${input}"`);
}

/** `18:20` today, otherwise `2026-10-23 18:20`, in local time. */
export function formatAlarmTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay ? clock : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}
