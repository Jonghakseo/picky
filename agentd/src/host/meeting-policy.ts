import type { MeetingActionKind, MeetingSegment } from "../domain/meeting.js";

/** `mm:ss`, with minutes beyond 59 for a long meeting (the transcript is read by minute). */
export function formatMeetingTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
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
 * Segments as the summarizer reads them, oldest first: `[mm:ss] me: text`. A track without a speaker has no label. A text transcript
 * that carries no times (every segment at 0) has no timestamps either, so the summarizer cannot quote a time that was never there.
 */
export function transcriptText(segments: readonly MeetingSegment[]): string {
  const timed = segments.some((segment) => segment.startMs > 0 || segment.endMs > 0);
  return segments.map((segment) => `${timed ? `[${formatMeetingTime(segment.startMs)}] ` : ""}${segment.speaker ? `${segment.speaker}: ` : ""}${segment.text.trim()}`).join("\n");
}

/** One memo as the summarizer reads it: `[mm:ss] text` when it was written during the recording, plain text after. */
export function memoText(memo: { text: string; atMs?: number }): string {
  const text = memo.text.trim();
  return memo.atMs !== undefined ? `[${formatMeetingTime(memo.atMs)}] ${text}` : text;
}

/** Names Groq's prompt should know: the title first, then the attendees, without repeats, within the contract's limit. */
export function transcriptionVocabulary(title: string, attendeeNames: readonly string[]): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of [title, ...attendeeNames]) {
    const trimmed = word.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    words.push(trimmed);
    if (words.length === 60) break;
  }
  return words;
}

/** What the mailbox item for the notes says: the summary, the decisions, and the actions with the time each was promised. */
export function notesMailBody(notes: { summary: string; decisions: readonly string[] }, actions: ReadonlyArray<{ number: number; title: string; evidenceMs?: number }>): string {
  const parts = [notes.summary.trim()];
  if (notes.decisions.length > 0) parts.push(notes.decisions.map((decision) => `- ${decision}`).join("\n"));
  if (actions.length > 0) {
    parts.push(actions.map((action) => `${action.number}. ${action.title}${action.evidenceMs !== undefined ? ` (${formatMeetingTime(action.evidenceMs)})` : ""}`).join("\n"));
  }
  return parts.filter((part) => part !== "").join("\n\n");
}

/** The mailbox's title limit is 120 characters; the meeting's title gives way, not the count. */
export function notesMailTitle(meetingTitle: string, openActionCount: number): string {
  const suffix = openActionCount > 0 ? ` 정리: 할 일 ${openActionCount}개` : " 정리";
  const room = 120 - [...suffix].length;
  const characters = [...meetingTitle.replace(/\s+/g, " ").trim()];
  const head = characters.length > room ? `${characters.slice(0, room - 1).join("")}…` : characters.join("");
  return `${head}${suffix}`;
}

export interface HandoffAction {
  number: number;
  title: string;
  kind: MeetingActionKind;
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
 * words each promise came from, so the Pickle needs no other context. An action of kind `draft` is a Gmail draft that is never sent.
 */
export function handoffInstructions(meeting: { title: string; summary?: string; decisions?: readonly string[] }, actions: readonly HandoffAction[]): string {
  const lines: string[] = [];
  lines.push(`This work comes from the meeting "${meeting.title}". Do the task${actions.length === 1 ? "" : "s"} below. Answer and write in the language the meeting was held in.`);
  if (meeting.summary?.trim()) lines.push("", "Meeting summary:", meeting.summary.trim());
  if (meeting.decisions && meeting.decisions.length > 0) lines.push("", "Decisions:", ...meeting.decisions.map((decision) => `- ${decision}`));
  lines.push("", actions.length === 1 ? "Task:" : "Tasks:");
  for (const action of actions) {
    const at = action.evidenceMs !== undefined ? ` (said at ${formatMeetingTime(action.evidenceMs)})` : "";
    lines.push(`${action.number}. ${action.title}${at}`);
    if (action.kind === "draft") lines.push("   This task is an email: create a Gmail draft only. Never send it; the user reviews and sends it.");
    if (action.quote?.trim()) lines.push(`   What was said: "${action.quote.trim()}"`);
    if (action.nearby?.trim()) lines.push("   Transcript around it:", ...action.nearby.trim().split("\n").map((line) => `   ${line}`));
  }
  return lines.join("\n");
}

/** The title of the Pickle that takes the actions: the action itself, or the meeting and a count for a group. */
export function handoffTitle(meetingTitle: string, actions: ReadonlyArray<{ title: string }>): string {
  const first = actions[0]?.title ?? meetingTitle;
  const title = actions.length === 1 ? first : `${meetingTitle} (${actions.length})`;
  return title.length > 120 ? `${title.slice(0, 119)}…` : title;
}
