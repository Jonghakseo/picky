/**
 * What goes to Groq (`PickyGroqChunkPlanner`, `PickyMeetingGroqPrompt`): the whole recording in one request when it fits the meetings'
 * share of an hour, else pieces cut at quiet points. Silence at both ends of a piece is dropped but for 0.3 s: Whisper once skipped a
 * whole piece that began with 3.6 s of it.
 */
import { FRAME_SECONDS } from "./levels";

/** A stretch of the recording, in its seconds. */
export interface Chunk {
  readonly start: number;
  readonly end: number;
}

/** A longer request could never be sent: this is a meeting's whole share of an hour. */
const MAXIMUM_CHUNK_SECONDS = 4_800;
export const MAXIMUM_UPLOAD_BYTES = 25_000_000;
/** AAC at 32 kbit/s, and a tenth for its container. */
const UPLOAD_BYTES_PER_SECOND = 4_400;
const SPEECH_DB = -45;
const KEPT_SILENCE_SECONDS = 0.3;
/** A cut is at the quietest moment of this long a stretch before the limit. */
const CUT_SEARCH_SECONDS = 60;
export const LONGEST_CHUNK_SECONDS = Math.min(MAXIMUM_CHUNK_SECONDS, MAXIMUM_UPLOAD_BYTES / UPLOAD_BYTES_PER_SECOND);

/** `frameDBs`: the loudness of every 100 ms. Pieces in which nobody speaks are left out. */
export function planChunks(frameDBs: readonly number[], longestSeconds = LONGEST_CHUNK_SECONDS): Chunk[] {
  const longest = Math.max(1, Math.floor(longestSeconds / FRAME_SECONDS));
  const searched = Math.max(1, Math.min(Math.trunc(CUT_SEARCH_SECONDS / FRAME_SECONDS), Math.trunc(longest / 3)));
  const kept = Math.round(KEPT_SILENCE_SECONDS / FRAME_SECONDS);
  const chunks: Chunk[] = [];
  for (let start = 0; start < frameDBs.length;) {
    let end = frameDBs.length;
    if (end - start > longest) {
      const limit = start + longest;
      const first = Math.max(start + 1, limit - searched);
      end = first;
      for (let frame = first + 1; frame < limit; frame += 1) if (frameDBs[frame]! < frameDBs[end]!) end = frame;
    }
    let from = start;
    while (from < end && !(frameDBs[from]! > SPEECH_DB)) from += 1;
    if (from < end) {
      let to = end;
      while (!(frameDBs[to - 1]! > SPEECH_DB)) to -= 1;
      chunks.push({ start: Math.max(start, from - kept) * FRAME_SECONDS, end: Math.min(end, to + kept) * FRAME_SECONDS });
    }
    start = end;
  }
  return chunks;
}

const MAXIMUM_PROMPT_TOKENS = 224;

/** Counted high, so that no tokenizer is needed: three Latin letters are a token, a Korean syllable up to two. */
export function estimatedTokens(text: string): number {
  const scalars = [...text];
  const ascii = scalars.filter((scalar) => scalar.codePointAt(0)! < 128).length;
  return Math.ceil(ascii / 3) + (scalars.length - ascii) * 2;
}

/** The names and terms Whisper would spell wrong, in order, each once, as many as fit. */
export function spellingPrompt(vocabulary: readonly string[]): string | undefined {
  const seen = new Set<string>();
  const terms: string[] = [];
  let used = 0;
  for (const raw of vocabulary) {
    const term = raw.trim();
    if (term === "" || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    // One more for the separator.
    used += estimatedTokens(term) + 1;
    if (used > MAXIMUM_PROMPT_TOKENS) break;
    terms.push(term);
  }
  return terms.length === 0 ? undefined : terms.join(", ");
}
