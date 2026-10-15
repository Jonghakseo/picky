/**
 * Display name of the main agent. The Mac app owns the persisted value; the daemon and the
 * gateway only validate and project it. `PickyMainAgentNamePolicy` (Swift) implements the same
 * policy and both sides run `contracts/main-agent-name/cases.json`.
 *
 * Policy order: NFC, trim Unicode White_Space, reject empty, reject forbidden characters,
 * cap at 24 extended grapheme clusters, then cap at 256 UTF-8 bytes. The name is data, never
 * an identifier: routing, permissions, and "is this main" checks must not read it.
 */
export const DEFAULT_MAIN_AGENT_DISPLAY_NAME = "Picky";
export const MAIN_AGENT_NAME_MAX_GRAPHEMES = 24;
export const MAIN_AGENT_NAME_MAX_UTF8_BYTES = 256;

export type MainAgentNameErrorCode = "empty" | "tooLong" | "invalidCharacters" | "tooLarge";

/** Carries only a stable code. It never embeds the rejected input, so it is safe to log. */
export class MainAgentNameError extends Error {
  constructor(readonly code: MainAgentNameErrorCode) {
    super(`Invalid main agent name: ${code}`);
    this.name = "MainAgentNameError";
  }
}

// Unicode White_Space: 0009..000D, 0020, 0085, 00A0, 1680, 2000..200A, 2028, 2029, 202F, 205F, 3000.
function isUnicodeWhiteSpace(codePoint: number): boolean {
  return (codePoint >= 0x0009 && codePoint <= 0x000d)
    || codePoint === 0x0020
    || codePoint === 0x0085
    || codePoint === 0x00a0
    || codePoint === 0x1680
    || (codePoint >= 0x2000 && codePoint <= 0x200a)
    || codePoint === 0x2028
    || codePoint === 0x2029
    || codePoint === 0x202f
    || codePoint === 0x205f
    || codePoint === 0x3000;
}

// C0, DEL, C1, line/paragraph separators, bidi embedding/override and isolate controls.
function isForbiddenCodePoint(codePoint: number): boolean {
  return codePoint <= 0x001f
    || (codePoint >= 0x007f && codePoint <= 0x009f)
    || codePoint === 0x2028
    || codePoint === 0x2029
    || (codePoint >= 0x202a && codePoint <= 0x202e)
    || (codePoint >= 0x2066 && codePoint <= 0x2069);
}

function trimUnicodeWhiteSpace(value: string): string {
  const codePoints = Array.from(value);
  let start = 0;
  let end = codePoints.length;
  while (start < end && isUnicodeWhiteSpace(codePoints[start]!.codePointAt(0)!)) start += 1;
  while (end > start && isUnicodeWhiteSpace(codePoints[end - 1]!.codePointAt(0)!)) end -= 1;
  return codePoints.slice(start, end).join("");
}

function countGraphemes(value: string): number {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)).length;
}

/** Returns the stored form of a user-entered name, or throws `MainAgentNameError`. */
export function normalizeMainAgentName(value: string): string {
  const trimmed = trimUnicodeWhiteSpace(value.normalize("NFC"));
  if (trimmed === "") throw new MainAgentNameError("empty");
  for (const character of trimmed) {
    if (isForbiddenCodePoint(character.codePointAt(0)!)) throw new MainAgentNameError("invalidCharacters");
  }
  if (countGraphemes(trimmed) > MAIN_AGENT_NAME_MAX_GRAPHEMES) throw new MainAgentNameError("tooLong");
  if (Buffer.byteLength(trimmed, "utf8") > MAIN_AGENT_NAME_MAX_UTF8_BYTES) throw new MainAgentNameError("tooLarge");
  return trimmed;
}

/** Display fallback for untrusted or legacy input: an unusable value becomes the default name. */
export function mainAgentDisplayName(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_MAIN_AGENT_DISPLAY_NAME;
  try {
    return normalizeMainAgentName(value);
  } catch {
    return DEFAULT_MAIN_AGENT_DISPLAY_NAME;
  }
}
