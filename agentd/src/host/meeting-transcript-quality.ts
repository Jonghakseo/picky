import type { MeetingSegment } from "../domain/meeting.js";

/**
 * Whisper-family transcribers invent text where speech is hard to hear: they repeat the prompt they were given, loop on one phrase, and
 * close a silent stretch with "감사합니다". The transcriber's own confidence numbers catch some of it (the app marks those); this policy
 * catches the rest from the text and its timing, for a run from any transcriber.
 *
 * A segment that looks invented is marked `suspect`. Nothing is deleted: the transcript still stores it and the Hub can show it. A
 * suspect segment is left out of what is read for meaning (the summarizer, live candidates, a Pickle's handoff, search).
 */

export interface UnclearTextContext {
  /** Names the transcriber's prompt carried (attendees, user terms). */
  vocabulary: readonly string[];
  /** The meeting's titles at the time (the user's or calendar's, and the one a summary may have written). */
  titles: readonly string[];
}

/** Letters and digits only, so "면담을 통해," and "면담을통해" compare equal. */
export function normalizeForComparison(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** An echo needs this many characters, so a short word that happens to sit inside a name or title is not taken for the prompt. */
const MIN_ECHO_CHARS = 3;
/** A phrase this long repeated twice is a loop; a shorter one ("아니 아니") is speech until it repeats `MIN_SHORT_LOOP_REPEATS` times. */
const MIN_LOOP_PHRASE_CHARS = 5;
const MIN_SHORT_LOOP_REPEATS = 4;
/** The same short text, this many segments in a row. */
const SHORT_REPEAT_MAX_CHARS = 12;
const SHORT_REPEAT_RUN = 3;
/** Silence that makes a closing phrase on its edge an invention. */
export const LONG_SILENCE_MS = 5_000;

const CLOSERS_EXACT = new Set(["감사합니다", "고맙습니다", "thankyou", "thanks"].map(normalizeForComparison));
const CLOSERS_CONTAINED = ["시청해주셔서감사합니다", "구독과좋아요", "좋아요와구독", "thanksforwatching"].map(normalizeForComparison);

function isGenericCloser(normalized: string): boolean {
  return CLOSERS_EXACT.has(normalized) || CLOSERS_CONTAINED.some((closer) => normalized.includes(closer));
}

/** One phrase repeated 2+ times (the last copy may be cut short): the phrase once, or nothing when the text is not a loop. */
export function collapseLoop(text: string): string | undefined {
  const tokens = text.split(/\s+/).map((raw) => ({ raw, key: normalizeForComparison(raw) })).filter((token) => token.key !== "");
  const count = tokens.length;
  for (let period = 1; period * 2 <= count; period += 1) {
    if (!tokens.every((token, index) => token.key === tokens[index % period]!.key)) continue;
    const repeats = Math.floor(count / period);
    const phraseChars = tokens.slice(0, period).reduce((sum, token) => sum + [...token.key].length, 0);
    if (phraseChars >= MIN_LOOP_PHRASE_CHARS || repeats >= MIN_SHORT_LOOP_REPEATS) return tokens.slice(0, period).map((token) => token.raw).join(" ").replace(/[,，、;:]+$/u, "");
    return undefined;
  }
  return undefined;
}

/** (c) The same short text, same speaker, in a row: every copy after the first. */
function markShortRepeats(segments: MeetingSegment[], normalized: readonly string[]): void {
  for (let start = 0; start < segments.length;) {
    let end = start + 1;
    while (end < segments.length && normalized[end] === normalized[start] && segments[end]!.speaker === segments[start]!.speaker && segments[end]!.voice === segments[start]!.voice) end += 1;
    const length = [...normalized[start]!].length;
    if (end - start >= SHORT_REPEAT_RUN && length > 0 && length <= SHORT_REPEAT_MAX_CHARS) {
      for (let index = start + 1; index < end; index += 1) segments[index]!.suspect = true;
    }
    start = end;
  }
}

/** (d) A closing phrase right before or after a long silence. With nothing before it, no silence is known before it. */
function markClosersInSilence(segments: MeetingSegment[], normalized: readonly string[]): void {
  let latestEnd: number | undefined;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (isGenericCloser(normalized[index]!)) {
      const before = latestEnd !== undefined ? segment.startMs - latestEnd : 0;
      const next = segments[index + 1];
      const after = next ? next.startMs - Math.max(segment.endMs, latestEnd ?? 0) : 0;
      if (before >= LONG_SILENCE_MS || after >= LONG_SILENCE_MS) segment.suspect = true;
    }
    latestEnd = Math.max(latestEnd ?? 0, segment.endMs);
  }
}

/**
 * The same segments, oldest first, with loops collapsed and invented-looking ones marked `suspect` (a mark already there stays).
 * Applying it again changes nothing.
 */
export function flagUnclearSegments(segments: readonly MeetingSegment[], context: UnclearTextContext): MeetingSegment[] {
  const prompts = [...context.vocabulary, ...context.titles].map(normalizeForComparison).filter((entry) => entry !== "");
  const ordered = segments.map((segment, index) => ({ segment, index })).sort((a, b) => a.segment.startMs - b.segment.startMs || a.index - b.index).map((entry) => ({ ...entry.segment }));
  const normalized: string[] = [];

  for (const segment of ordered) {
    // (b) A loop: the phrase once.
    const collapsed = collapseLoop(segment.text);
    if (collapsed !== undefined) {
      segment.text = collapsed;
      segment.suspect = true;
    }
    const text = normalizeForComparison(segment.text);
    normalized.push(text);
    // (a) The prompt said back: the whole segment is a name or the title, or a piece of one.
    if ([...text].length >= MIN_ECHO_CHARS && prompts.some((entry) => entry.includes(text))) segment.suspect = true;
  }
  markShortRepeats(ordered, normalized);
  markClosersInSilence(ordered, normalized);
  return ordered;
}

/** The segments a reader (summarizer, search, handoff) should take as speech. */
export function readableSegments<T extends { suspect?: boolean | undefined }>(segments: readonly T[]): T[] {
  return segments.filter((segment) => segment.suspect !== true);
}
