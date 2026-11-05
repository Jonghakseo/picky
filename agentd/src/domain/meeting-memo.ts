import { formatMeetingTime } from "../host/meeting-policy.js";

/**
 * A meeting's memo is one Markdown text the user writes before, during (the meeting card adds one timed line per memo), or after the
 * meeting. These are its rules, shared by the Host's commands, the CLI, and the migration's reading of the old memo rows.
 */
export const MEETING_MEMO_MAX_CHARS = 20_000;

/** The memo as stored: line breaks made plain and the ends trimmed; empty text clears it (null). */
export function meetingMemo(text: string): string | null {
  const memo = text.replace(/\r\n?/g, "\n").trim();
  return memo === "" ? null : memo;
}

/** One line to append: `- mm:ss text` when `atMs` is given, else `- text`. A card memo is one line, so any gap with a line break is one space. */
export function memoLine(text: string, atMs?: number): string {
  const oneLine = text.trim().replace(/[^\S\r\n]*[\r\n]\s*/gu, " ");
  return atMs !== undefined ? `- ${formatMeetingTime(atMs)} ${oneLine}` : `- ${oneLine}`;
}

/** The document with `line` added at the end. */
export function appendMemoLine(doc: string | undefined, line: string): string {
  return doc === undefined || doc === "" ? line : `${doc}\n${line}`;
}

export type MemoMerge = { memo: string } | { conflict: true };

/**
 * What a save becomes when the editor opened on `base` and wrote `text`. Nobody else touched the memo: `text`. Only lines were appended
 * since (the card, while the editor was open): `text` with those lines kept after it. Anything else changed it: a conflict, and the
 * user loads it again instead of losing the other edit.
 */
export function mergeMemo(current: string | undefined, base: string, text: string): MemoMerge {
  const now = (current ?? "").replace(/\r\n?/g, "\n");
  const opened = base.replace(/\r\n?/g, "\n");
  if (now === opened) return { memo: text };
  if (!now.startsWith(opened)) return { conflict: true };
  const rest = now.slice(opened.length);
  // The appended part has to start at a line break: "abc" opened and "abcd" now is an edit of the last line, not an appended line.
  if (opened !== "" && !rest.startsWith("\n")) return { conflict: true };
  const appended = rest.replace(/^\n+/u, "");
  if (appended === "") return { memo: text };
  return { memo: text === "" ? appended : `${text}\n${appended}` };
}
