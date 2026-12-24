/** `PickyNarrationPaceModel`: how long narration takes to reach a drawing, from the weight of the text before it. */
import { sanitizedTextForSpeech } from "./speech-text";

/** Between the voice accepting an utterance and the first sound. */
export const SPEECH_PREROLL_SECONDS = 0.92;
export const SECONDS_PER_WEIGHT_UNIT = 0.0837;

const BY_CATEGORY: readonly (readonly [RegExp, number])[] = [
  [/^\p{M}$/u, 0],
  [/^[\p{P}\p{S}]$/u, 0.5],
  [/^\p{N}$/u, 3.5],
  [/^\p{Z}$/u, 0.2],
];

/** Hangul 2.5, Han 3.0, kana 2.2: inclusive code point ranges. */
const BY_RANGE: readonly (readonly [first: number, last: number, weight: number])[] = [
  [0xac00, 0xd7af, 2.5],
  [0x1100, 0x11ff, 2.5],
  [0x3130, 0x318f, 2.5],
  [0x4e00, 0x9fff, 3],
  [0x3400, 0x4dbf, 3],
  [0xf900, 0xfaff, 3],
  [0x3040, 0x30ff, 2.2],
  [0x20001, 0x10ffff, 3],
];

export function characterWeight(character: string): number {
  if (/^[A-Za-z]$/.test(character)) return 1;
  const category = BY_CATEGORY.find(([pattern]) => pattern.test(character));
  if (category) return category[1];
  const code = character.codePointAt(0) ?? 0;
  return BY_RANGE.find(([first, last]) => code >= first && code <= last)?.[2] ?? 1;
}

/** The weight of `text` as it is spoken: Markdown, parentheses, addresses and paths do not count as written. */
export function narrationWeight(text: string): number {
  let sum = 0;
  for (const character of sanitizedTextForSpeech(text)) sum += characterWeight(character);
  return sum;
}
