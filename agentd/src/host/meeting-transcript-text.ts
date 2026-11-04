import type { MeetingSegment } from "../domain/meeting.js";

/**
 * Reads a transcript the user exported or wrote as text (docs/meeting-mode-implementation.md): txt, md, srt, vtt. The Host reads it as it
 * is, with no transcriber, and the meeting goes straight to summarizing. A speaker's name is not `me` or `them`, so `speaker` stays empty
 * and the name leads the text (`마야: ...`).
 *
 * Styles it reads where they can be told apart without guessing:
 * - SRT and WebVTT cues (`00:00:01,000 --> 00:00:03,500`), including WebVTT voice tags (`<v 마야>`; Teams).
 * - `[00:12:03] 이름: 말` and `00:12 이름 말` on one line.
 * - A header line, then the words on the lines below: `[이름] 00:12:03` (Zoom) and `이름 00:12` (Clova Note, Teams).
 * - Lines with no times at all: each line is one segment, with no time.
 */

export interface ParsedTranscript {
  segments: MeetingSegment[];
  /** The end of the last timed segment. Absent when the text carries no times. */
  durationMs?: number;
}

/** A transcript larger than this is not a text transcript anyone wrote or exported; reading it whole would only cost memory. */
export const MAX_TEXT_TRANSCRIPT_BYTES = 8 * 1024 * 1024;

export class TranscriptTextError extends Error {}

/** UTF-8 (with or without a BOM) or UTF-16 with a BOM; a file that is neither is read as EUC-KR, which older Korean tools still write. */
export function decodeTranscriptBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    try {
      return new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
    } catch {
      throw new TranscriptTextError("The file is not readable text (UTF-8, UTF-16, or EUC-KR).");
    }
  }
}

export function parseTranscriptText(content: string, extension: string): ParsedTranscript {
  const normalized = content.replace(/\r\n?/g, "\n");
  const ext = extension.toLowerCase();
  const segments = ext === "srt" || ext === "vtt" ? parseCues(normalized, ext) : parseLines(normalized, ext === "md");
  if (segments.length === 0) throw new TranscriptTextError("The file has no text to read.");
  const timed = segments.some((segment) => segment.endMs > 0 || segment.startMs > 0);
  const durationMs = timed ? Math.max(...segments.map((segment) => segment.endMs)) : undefined;
  return { segments, ...(durationMs !== undefined ? { durationMs } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------------------------------------------------

const CLOCK = String.raw`\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?`;
const CLOCK_ONLY = new RegExp(`^(\\d{1,3}):(\\d{2})(?::(\\d{2}))?(?:[.,](\\d{1,3}))?$`);

interface Clock {
  ms: number;
  /** `h:mm:ss` rather than `mm:ss`. */
  hours: boolean;
}

/** `12:03` is minutes and seconds, `1:12:03` hours, minutes, and seconds; both may carry milliseconds. */
function parseClock(text: string): Clock | undefined {
  const match = CLOCK_ONLY.exec(text.trim());
  if (!match) return undefined;
  const hours = match[3] !== undefined;
  const [first, second, third] = [Number(match[1]), Number(match[2]), match[3] === undefined ? 0 : Number(match[3])];
  const seconds = hours ? first * 3600 + second * 60 + third : first * 60 + second;
  if ((hours && second > 59) || (hours ? third : second) > 59) return undefined;
  const fraction = match[4] === undefined ? 0 : Number(match[4].padEnd(3, "0"));
  return { ms: seconds * 1000 + fraction, hours };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// SRT and WebVTT
// ---------------------------------------------------------------------------------------------------------------------------------

const CUE_TIMING = new RegExp(`^\\s*(${CLOCK})\\s*-->\\s*(${CLOCK})`);

function parseCues(content: string, ext: string): MeetingSegment[] {
  const segments: MeetingSegment[] = [];
  for (const block of content.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const timingIndex = lines.findIndex((line) => CUE_TIMING.test(line));
    if (timingIndex < 0) continue;
    const timing = CUE_TIMING.exec(lines[timingIndex]!)!;
    const start = parseClock(timing[1]!);
    const end = parseClock(timing[2]!);
    if (!start || !end) continue;
    const text = cueText(lines.slice(timingIndex + 1), ext === "vtt");
    if (text === "") continue;
    segments.push({ startMs: start.ms, endMs: Math.max(start.ms, end.ms), text });
  }
  return segments.sort((a, b) => a.startMs - b.startMs);
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " ", "&lrm;": "", "&rlm;": "" };

/** The words of one cue, on one line. A WebVTT voice tag becomes the `Name: ` that leads the line; other tags are dropped. */
function cueText(lines: readonly string[], vtt: boolean): string {
  const pieces: string[] = [];
  for (const raw of lines) {
    let line = raw;
    if (vtt) line = line.replace(/<v(?:\.[^\s>]*)?\s+([^>]+)>/g, (_match, name: string) => `\u0000${name.trim()}: `);
    line = line.replace(/\{\\[^}]*\}/g, "").replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|nbsp|lrm|rlm|#39);/g, (entity) => ENTITIES[entity] ?? entity);
    line = line.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
    if (line !== "") pieces.push(line);
  }
  // A voice tag repeated on each line of one cue (`<v Maya>a</v>\n<v Maya>b</v>`) names the speaker once.
  const deduped = pieces.map((piece, index) => {
    const name = /^([^:]{1,60}):\s/.exec(piece)?.[1];
    const previous = index > 0 ? /^([^:]{1,60}):\s/.exec(pieces[index - 1]!)?.[1] : undefined;
    return vtt && name !== undefined && name === previous ? piece.slice(name.length + 1).trim() : piece;
  });
  return deduped.join(" ").trim();
}

// ---------------------------------------------------------------------------------------------------------------------------------
// txt and md
// ---------------------------------------------------------------------------------------------------------------------------------

/** `[이름] 00:12:03`: the speaker and the time on a line of their own, the words below (Zoom). */
const BRACKET_HEADER = new RegExp(`^\\[([^\\]]{1,60})\\]\\s+[(\\[]?(${CLOCK})[)\\]]?\\s*$`);
/** `이름 00:12`: the same with no brackets (Clova Note, Teams). Only believed when several lines look like it, so a sentence that ends in a time is not a speaker. */
const PLAIN_HEADER = new RegExp(`^([^\\d\\[\\]:]{1,40}?(?:\\s\\d{1,3})?)\\s+[(\\[]?(${CLOCK})[)\\]]?\\s*$`);
/** `[00:12:03] 이름: 말` and `00:12 이름 말`: the time first, then everything said on that line. */
const INLINE_TIME = new RegExp(`^[(\\[]?(${CLOCK})[)\\]]?\\s*[-–—]?\\s*(.+)$`);
/** A time on a line of its own: the words follow below. */
const TIME_ONLY = new RegExp(`^[(\\[]?(${CLOCK})[)\\]]?$`);

interface Pending {
  startMs: number | undefined;
  hours: boolean;
  name?: string;
  parts: string[];
}

interface Entry {
  startMs: number | undefined;
  hours: boolean;
  text: string;
}

function parseLines(content: string, markdown: boolean): MeetingSegment[] {
  const lines = content.split("\n").map((line) => (markdown ? stripMarkdown(line) : line.trim()));
  const allowPlainHeader = lines.filter((line) => PLAIN_HEADER.test(line) && !INLINE_TIME.test(line)).length >= 2;
  const isTimed = (line: string): boolean => BRACKET_HEADER.test(line) || INLINE_TIME.test(line) || TIME_ONLY.test(line) || (allowPlainHeader && PLAIN_HEADER.test(line));
  const timed = lines.some(isTimed);

  const entries: Entry[] = [];
  let current = undefined as Pending | undefined;
  const flush = (): void => {
    const pending = current;
    current = undefined;
    if (!pending) return;
    const words = pending.parts.join(" ").replace(/\s+/g, " ").trim();
    if (words === "") return;
    entries.push({ startMs: pending.startMs, hours: pending.hours, text: pending.name ? `${pending.name}: ${words}` : words });
  };
  const begin = (pending: Pending): void => {
    flush();
    current = pending;
  };

  for (const line of lines) {
    if (line === "") {
      flush();
      continue;
    }
    const header = BRACKET_HEADER.exec(line) ?? (allowPlainHeader && !INLINE_TIME.test(line) ? PLAIN_HEADER.exec(line) : null);
    const headerClock = header ? parseClock(header[2]!) : undefined;
    if (header && headerClock) {
      begin({ startMs: headerClock.ms, hours: headerClock.hours, name: header[1]!.trim(), parts: [] });
      continue;
    }
    const alone = TIME_ONLY.exec(line);
    const aloneClock = alone ? parseClock(alone[1]!) : undefined;
    if (alone && aloneClock) {
      begin({ startMs: aloneClock.ms, hours: aloneClock.hours, parts: [] });
      continue;
    }
    const inline = INLINE_TIME.exec(line);
    const inlineClock = inline ? parseClock(inline[1]!) : undefined;
    if (inline && inlineClock) {
      begin({ startMs: inlineClock.ms, hours: inlineClock.hours, parts: [inline[2]!] });
      continue;
    }
    const open = current as Pending | undefined;
    if (open) open.parts.push(line);
    else if (timed) begin({ startMs: undefined, hours: false, parts: [line] });
    // No times anywhere: each line is its own segment.
    else entries.push({ startMs: undefined, hours: false, text: line });
  }
  flush();
  return toSegments(entries, timed);
}

/**
 * A missing start follows the entry before it, an end is the next start, and a clock that starts past an hour is a time of day (a
 * Zoom caption file), so it is made relative to the first.
 */
function toSegments(entries: readonly Entry[], timed: boolean): MeetingSegment[] {
  if (!timed) return entries.map((entry) => ({ startMs: 0, endMs: 0, text: entry.text }));
  const firstTimed = entries.find((entry) => entry.startMs !== undefined);
  const base = firstTimed && firstTimed.hours && firstTimed.startMs! >= 3_600_000 ? firstTimed.startMs! : 0;
  const starts: number[] = [];
  let last = 0;
  for (const entry of entries) {
    last = entry.startMs !== undefined ? Math.max(0, entry.startMs - base) : last;
    starts.push(last);
  }
  return entries.map((entry, index) => {
    const startMs = starts[index]!;
    const next = starts[index + 1];
    return { startMs, endMs: next !== undefined && next > startMs ? next : startMs, text: entry.text };
  });
}

function stripMarkdown(line: string): string {
  return line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)/, "").replace(/(\*\*|__)/g, "").trim();
}
