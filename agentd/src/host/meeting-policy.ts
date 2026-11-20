import type { MeetingActionOwner, MeetingSegment } from "../domain/meeting.js";
import { meetingSegmentSpeakerLabel } from "../domain/meeting.js";

import { formatMeetingTime, meetingLink } from "../domain/meeting-reference.js";
import { MeetingError } from "./meeting-error.js";

export { formatMeetingTime };

/**
 * A recorded or imported meeting moved to when it really started (an import whose file dates were wrong); its end moves with it, so the
 * length stays the recording's. A planned meeting starts with its event, and a recording with its capture.
 */
export function movedMeetingStart(
  record: { status: string; startedAt?: number; endedAt?: number; durationMs?: number },
  startedAt: number,
): { startedAt: number; endedAt?: number } {
  if (record.status === "planned") throw new MeetingError("meetingWrongState", "A planned meeting starts when its event does.");
  if (record.status === "recording" || record.status === "paused") throw new MeetingError("meetingWrongState", "The meeting is being recorded; its start is the recording's.");
  const length = record.durationMs ?? (record.startedAt !== undefined && record.endedAt !== undefined ? record.endedAt - record.startedAt : undefined);
  return { startedAt, ...(length !== undefined ? { endedAt: startedAt + length } : {}) };
}

/** The title of a meeting nobody named. A summary may replace it (`title_set` is false). */
export function defaultMeetingTitle(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `Meeting ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The title an imported file gets without one: its name without the extension. */
export function titleFromFileName(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? file;
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/\s+/g, " ").trim();
  return base === "" ? "Imported recording" : base.slice(0, 300);
}

/**
 * Segments as the summarizer reads them, oldest first: `[mm:ss] me: text`, or `[mm:ss] speaker-2: text` for a diarized voice. A track
 * without a speaker has no label. A text transcript
 * that carries no times (every segment at 0) has no timestamps either, so the summarizer cannot quote a time that was never there.
 */
export function transcriptText(segments: readonly MeetingSegment[]): string {
  const timed = segments.some((segment) => segment.startMs > 0 || segment.endMs > 0);
  return segments.map((segment) => {
    const label = meetingSegmentSpeakerLabel(segment);
    return `${timed ? `[${formatMeetingTime(segment.startMs)}] ` : ""}${label ? `${label}: ` : ""}${segment.text.trim()}`;
  }).join("\n");
}

/**
 * Names Groq's prompt should know: attendee names (from the event or given by the user), then the user's own terms, without repeats,
 * within the contract's limit. Never the meeting title: Whisper says prompt text back where speech is unclear, and a title (one the
 * summarizer wrote, even) turned into dozens of invented lines in a long interview.
 */
export function transcriptionVocabulary(attendeeNames: readonly string[], userTerms: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of [...attendeeNames, ...userTerms]) {
    const trimmed = word.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    words.push(trimmed);
    if (words.length === 60) break;
  }
  return words;
}

export interface HandoffAction {
  number: number;
  title: string;
  owner: MeetingActionOwner;
  ownerName?: string;
  evidenceMs?: number;
  quote?: string;
  /** The transcript around the promise, already cut to size. */
  nearby?: string;
}

/** How much transcript around one promise goes into a Pickle's prompt. */
export const HANDOFF_CONTEXT_WINDOW_MS = 60_000;
export const HANDOFF_CONTEXT_MAX_CHARS = 2_500;

/**
 * The first message of a Pickle that takes meeting actions (docs/meeting-mode-plan.md 4.5). It carries the meeting's summary and the
 * words each promise came from, so the Pickle needs no other context. Any email it writes stays an unsent Gmail draft.
 */
export function handoffInstructions(meeting: { id?: string; title: string; summary?: string; decisions?: readonly string[] }, actions: readonly HandoffAction[]): string {
  const lines: string[] = [];
  lines.push(`This work comes from the meeting "${meeting.title}". Do the task${actions.length === 1 ? "" : "s"} below. Answer and write in the language the meeting was held in.`);
  // The link reads the rest of the meeting when the summary and the quoted lines are not enough; `t` starts at the promise.
  if (meeting.id) lines.push(`The whole meeting: \`picky meeting-show ${meetingLink(meeting.id)}\`, and \`picky meeting-transcript <link>\` for what was said.`);
  if (meeting.summary?.trim()) lines.push("", "Meeting summary:", meeting.summary.trim());
  if (meeting.decisions && meeting.decisions.length > 0) lines.push("", "Decisions:", ...meeting.decisions.map((decision) => `- ${decision}`));
  lines.push("", "When a task means writing to someone, create a Gmail draft only. Never send it; the user reviews and sends it.");
  lines.push("", actions.length === 1 ? "Task:" : "Tasks:");
  for (const action of actions) {
    const at = action.evidenceMs !== undefined ? ` (said at ${formatMeetingTime(action.evidenceMs)})` : "";
    lines.push(`${action.number}. ${action.title}${at}`);
    if (action.owner === "other") {
      const who = action.ownerName ? action.ownerName : "someone else in the meeting";
      lines.push(`   This was ${who}'s promise, not the user's. Help the user follow it up; do not do it in their place.`);
    }
    if (action.quote?.trim()) lines.push(`   What was said: "${action.quote.trim()}"`);
    if (action.nearby?.trim()) lines.push("   Transcript around it:", ...action.nearby.trim().split("\n").map((line) => `   ${line}`));
    if (meeting.id && action.evidenceMs !== undefined) lines.push(`   Link to that moment: ${meetingLink(meeting.id, action.evidenceMs)}`);
  }
  return lines.join("\n");
}

/** The title of the Pickle that takes the actions: the action itself, or the meeting and a count for a group. */
export function handoffTitle(meetingTitle: string, actions: ReadonlyArray<{ title: string }>): string {
  const first = actions[0]?.title ?? meetingTitle;
  const title = actions.length === 1 ? first : `${meetingTitle} (${actions.length})`;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}

// MARK: Step 2: calendar sync, briefings, live candidates

/** How far ahead a calendar sync reads, and how often it runs. */
export const CALENDAR_SYNC_WINDOW_MS = 36 * 60 * 60_000;
export const CALENDAR_SYNC_INTERVAL_MS = 15 * 60_000;
/** A briefing is written this long before it arrives, so the primary has time and a late tick still lands before the meeting. */
export const BRIEFING_HEAD_START_MS = 15 * 60_000;
/**
 * A briefing the user gave something to work from (a memo, context, or standing instructions) is gathered by a Task in the primary,
 * which opens the user's links and takes minutes: it starts this long before it arrives.
 */
export const BRIEFING_RESEARCH_HEAD_START_MS = 30 * 60_000;
/** A memo or context changed after its briefing was written: the briefing is written again once they have been left alone this long. */
export const BRIEFING_REWRITE_QUIET_MS = 60_000;
/** Only meetings starting within this window are briefed. */
export const BRIEFING_WINDOW_MS = 24 * 60 * 60_000;
export const BRIEFING_PAST_MEETINGS = 5;
export const LIVE_CANDIDATES_CAP = 20;
/** A planned meeting that was not recorded in time stops being recorded on its own this long after it should have started (when it has no end). */
export const AUTO_RECORD_OPEN_MS = 60 * 60_000;

/** What `MeetingCalendar` gives for one event, as far as the planner reads it. */
export interface PlannableEvent {
  status: "confirmed" | "tentative" | "cancelled";
  allDay: boolean;
  attendees: ReadonlyArray<{ self?: boolean | undefined; response?: string | undefined }>;
  conferenceUrl?: string | undefined;
}

/** The user said no to this event (their own attendee row answered `declined`). */
export function isDeclinedEvent(event: Pick<PlannableEvent, "attendees">): boolean {
  return event.attendees.some((attendee) => attendee.self === true && attendee.response === "declined");
}

/** Whether a calendar event becomes a planned meeting: a real meeting (someone else is invited, or there is a call link), not an all-day entry, not cancelled, not declined by the user. */
export function isPlannableEvent(event: PlannableEvent): boolean {
  if (event.status === "cancelled" || event.allDay || isDeclinedEvent(event)) return false;
  return event.attendees.some((attendee) => attendee.self !== true) || (event.conferenceUrl?.trim() ?? "") !== "";
}

const normalizeText = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** The same title, or one inside the other, or most words in common (a weekly "Partner sync" and "Partner sync: Q4"). */
export function similarTitle(a: string, b: string): boolean {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (left === "" || right === "") return false;
  if (left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if ([...short].length >= 4 && long.includes(short)) return true;
  const leftWords = new Set(left.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== ""));
  const rightWords = new Set(right.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== ""));
  if (leftWords.size === 0 || rightWords.size === 0) return false;
  const shared = [...leftWords].filter((word) => rightWords.has(word)).length;
  return shared / Math.min(leftWords.size, rightWords.size) >= 0.6 && shared >= 2;
}

/** At least one attendee in common, by email when both have one, by name otherwise. */
export function sharesAttendee(a: ReadonlyArray<{ name: string; email?: string | undefined }>, b: ReadonlyArray<{ name: string; email?: string | undefined }>): boolean {
  return a.some((left) => b.some((right) => {
    if (left.email && right.email) return left.email.trim().toLowerCase() === right.email.trim().toLowerCase();
    return normalizeText(left.name) === normalizeText(right.name);
  }));
}

/** The briefing's mailbox title, within the mailbox's 120 characters: the meeting's title gives way, not the suffix. */
export function briefingMailTitle(meetingTitle: string): string {
  const suffix = " 브리핑";
  const room = 120 - [...suffix].length;
  const characters = [...meetingTitle.replace(/\s+/g, " ").trim()];
  const head = characters.length > room ? `${characters.slice(0, room - 1).join("")}…` : characters.join("");
  return `${head}${suffix}`;
}

/** New live lines as the candidate finder reads them: `[mm:ss] me: text`. */
export function liveLinesText(lines: ReadonlyArray<{ atMs: number; speaker?: "me" | "them" | undefined; text: string }>): string {
  return lines
    .filter((line) => line.text.trim() !== "")
    .map((line) => `[${formatMeetingTime(line.atMs)}] ${line.speaker ? `${line.speaker}: ` : ""}${line.text.trim()}`)
    .join("\n");
}

/** `normalizeText` for comparing candidate titles. */
export const candidateKey = (title: string): string => normalizeText(title);
