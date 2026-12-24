/** Where the grids put timed items, how they title them, and what their details offer (`PickyCalendarTimeline`, `PickyCalendarRecordChoice`). */
import { hourOf, isSameDay } from "./days";
import { isRecording, type CalendarItem } from "./items";
import type { CalendarMeeting } from "./types";

const MINUTE_MS = 60_000;

/** An item without an end takes 30 minutes, and one being recorded grows to now. */
export function drawnEnd(item: CalendarItem, now: number): number {
  if (item.end !== undefined && item.end > item.start) return item.end;
  if (item.kind === "meeting" && isRecording(item.meeting) && now > item.start) return now;
  return item.start + 30 * MINUTE_MS;
}

/** What a series of meetings repeats before the part that differs: `Weekly 1:1 - Minji`, `Review: API`, `1:1 (Sam)`. */
const SEPARATORS = [" - ", " \u2013 ", " \u2014 ", ": ", " | ", " / ", " \u00b7 ", " ("];

function rest(title: string, prefix: string): string {
  const text = title.slice(prefix.length).trim();
  return (prefix.endsWith("(") && text.endsWith(")") ? text.slice(0, -1) : text).trim();
}

/** The longest start, up to a separator, that both share when each has something else after it. */
function sharedPrefix(one: string, other: string): string | undefined {
  let best: string | undefined;
  for (const separator of SEPARATORS) {
    for (let at = one.indexOf(separator); at >= 0; at = one.indexOf(separator, at + separator.length)) {
      const prefix = one.slice(0, at + separator.length);
      if (!other.startsWith(prefix) || prefix.length <= (best?.length ?? 0)) continue;
      const [left, right] = [rest(one, prefix), rest(other, prefix)];
      if (left !== "" && right !== "" && left !== right && one.slice(0, at).trim() !== "") best = prefix;
    }
  }
  return best;
}

const withoutSeparator = (prefix: string): string => prefix.slice(0, prefix.length - (SEPARATORS.find((separator) => prefix.endsWith(separator))?.length ?? 0)).trim();

/**
 * Titles for items that follow each other within a minute and share a start. Cut to a line or two they would all read the same, so
 * the part that differs goes first: `CTO 1:1 - Minji` reads `Minji \u00b7 CTO 1:1`. Only titles that change are returned, by item id.
 */
export function distinguishedTitles(items: readonly CalendarItem[], now: number): Map<string, string> {
  const timed = items.filter((item) => !item.isAllDay).sort((one, other) => one.start - other.start);
  const titles = new Map<string, string>();
  for (let index = 0; index < timed.length;) {
    const run = [timed[index]!];
    let prefix: string | undefined;
    for (let next = index + 1; next < timed.length; next += 1) {
      const [previous, candidate] = [run.at(-1)!, timed[next]!];
      if (!isSameDay(previous.start, candidate.start) || Math.abs(candidate.start - drawnEnd(previous, now)) > MINUTE_MS) break;
      const shared = sharedPrefix(previous.title, candidate.title);
      if (shared === undefined || (prefix !== undefined && shared !== prefix)) break;
      prefix = shared;
      run.push(candidate);
    }
    if (prefix !== undefined) for (const item of run) titles.set(item.id, `${rest(item.title, prefix)} \u00b7 ${withoutSeparator(prefix)}`);
    index += run.length;
  }
  return titles;
}

export interface Column {
  column: number;
  count: number;
}

/** Side by side columns for one day: an item takes the first free one, and all that overlap in a chain share the count. */
export function overlapColumns(items: readonly CalendarItem[], now: number): Map<string, Column> {
  const sorted = items.filter((item) => !item.isAllDay).sort((one, other) => one.start - other.start || drawnEnd(other, now) - drawnEnd(one, now));
  const placed = new Map<string, Column>();
  let cluster: Column[] = [];
  let ends: number[] = [];
  let clusterEnd = -Infinity;
  const close = (): void => {
    for (const slot of cluster) slot.count = ends.length;
    [cluster, ends] = [[], []];
  };
  for (const item of sorted) {
    if (item.start >= clusterEnd) close();
    const end = drawnEnd(item, now);
    const free = ends.findIndex((taken) => taken <= item.start);
    const slot = { column: free < 0 ? ends.length : free, count: 1 };
    ends[slot.column] = end;
    cluster.push(slot);
    placed.set(item.id, slot);
    clusterEnd = Math.max(clusterEnd, end);
  }
  close();
  return placed;
}

/** The hour the week opens at: before the next item today, else today's last, else the period's first, else 8:00. */
export function openingHour(items: readonly CalendarItem[], now: number): number {
  const timed = items.filter((item) => !item.isAllDay).sort((one, other) => one.start - other.start);
  const today = timed.filter((item) => isSameDay(item.start, now));
  const target = today.find((item) => drawnEnd(item, now) >= now) ?? today.at(-1) ?? timed[0];
  return target ? Math.max(0, hourOf(target.start) - 1) : 8;
}

const isUnlinkedRecording = (item: CalendarItem): boolean => item.kind === "meeting" && item.meeting.event === undefined;
const isTimedEvent = (item: CalendarItem): boolean => item.kind === "event" && !item.isAllDay;

/** Events a recording may belong to, or recordings an event may have, by how long they overlap. Only the user links them. */
export function linkCandidates(item: CalendarItem, items: readonly CalendarItem[], now: number): CalendarItem[] {
  const wantsEvents = isUnlinkedRecording(item);
  if (!wantsEvents && !isTimedEvent(item)) return [];
  const overlap = (other: CalendarItem): number => Math.min(drawnEnd(item, now), drawnEnd(other, now)) - Math.max(item.start, other.start);
  return items.filter((other) => other.id !== item.id && (wantsEvents ? isTimedEvent(other) : isUnlinkedRecording(other)) && overlap(other) > 0).sort((one, other) => overlap(other) - overlap(one));
}

/** From ten minutes before the start until the end, or an hour after the start when there is none (`PickyMeetingRecordWindow`). */
const RECORD_LEAD_MS = 10 * MINUTE_MS;
const RECORD_FALLBACK_MS = 60 * MINUTE_MS;
export type RecordPhase = "notYet" | "open" | "over";
export function recordPhase({ start, end, isAllDay = false }: { start: number; end?: number; isAllDay?: boolean }, now: number): RecordPhase {
  if (isAllDay || now >= (end ?? start + RECORD_FALLBACK_MS)) return "over";
  return now >= start - RECORD_LEAD_MS ? "open" : "notYet";
}

/** What the details offer, given that one meeting is recorded at a time. `switch`: starting this one ends the other. */
export type RecordChoice = { kind: "record" | "unavailable" } | { kind: "switch" | "link"; recording: CalendarMeeting };
export function recordChoice(item: CalendarItem, recording: CalendarMeeting | undefined, candidates: readonly CalendarItem[], canRecordNow: boolean): RecordChoice {
  const other = recording && recording.id !== item.meeting?.id ? recording : undefined;
  if (other && item.kind === "event" && candidates.some((candidate) => candidate.meeting?.id === other.id)) return { kind: "link", recording: other };
  if (!canRecordNow) return { kind: "unavailable" };
  return other ? { kind: "switch", recording: other } : { kind: "record" };
}
export const startsRecording = ({ kind }: RecordChoice): boolean => kind === "record" || kind === "switch";
