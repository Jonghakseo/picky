/**
 * How a meeting is named outside the Host: its id, `latest`, or the link the app copies, `picky://meeting/<id>` with an optional
 * position in the recording, `?t=mm:ss`. The Host takes any of them wherever a command names a meeting, so every CLI command, the
 * app, and the phone accept a pasted link; `meeting-transcript` also starts at the link's position.
 */

const LINK_PATTERN = /^picky:\/\/meeting\/([^/?#\s]+)\/?(?:\?([^#\s]*))?(?:#\S*)?$/i;
const OFFSET_PATTERN = /^(\d+):(\d{2})(?::(\d{2}))?$/;

export interface MeetingReference {
  /** The meeting id, or `latest`. */
  meetingId: string;
  /** The link's `t`, in milliseconds from the start of the recording. */
  atMs?: number;
}

/** `mm:ss`, with minutes beyond 59 for a long meeting (the transcript is read by minute). */
export function formatMeetingTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** `mm:ss` or `h:mm:ss` to milliseconds; `undefined` when it is neither. */
export function parseMeetingOffset(value: string): number | undefined {
  const match = OFFSET_PATTERN.exec(value.trim());
  if (!match) return undefined;
  const [hours, minutes, seconds] = match[3] === undefined ? [0, Number(match[1]), Number(match[2])] : [Number(match[1]), Number(match[2]), Number(match[3])];
  if (seconds > 59 || (match[3] !== undefined && minutes > 59)) return undefined;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

/** An id, `latest`, or a `picky://meeting/<id>[?t=mm:ss]` link. Anything else is taken as an id, for the Host to look up. */
export function parseMeetingReference(value: string): MeetingReference {
  const trimmed = value.trim();
  const link = LINK_PATTERN.exec(trimmed);
  if (!link) return { meetingId: trimmed };
  const meetingId = safeDecode(link[1]!);
  const t = link[2] !== undefined ? new URLSearchParams(link[2]).get("t") : null;
  const atMs = t !== null ? parseMeetingOffset(t) : undefined;
  return atMs !== undefined ? { meetingId, atMs } : { meetingId };
}

/** The link the app copies: `picky://meeting/<id>`, with `?t=mm:ss` for a position in the recording. */
export function meetingLink(meetingId: string, atMs?: number): string {
  const base = `picky://meeting/${encodeURIComponent(meetingId)}`;
  return atMs !== undefined ? `${base}?t=${formatMeetingTime(atMs)}` : base;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
