/**
 * Cuts a reply that arrives in pieces into sentences the app can speak one at a time (docs/virtual-meeting-implementation.md 6.2).
 *
 * A sentence ends at `.`, `!`, `?`, `…` (and their full-width forms) followed by a space or a line break, or at a line break alone.
 * Closing quotes and brackets right after the mark stay with the sentence. A mark with no space after it ("3.5", "picky.day") is not an
 * end. A piece shorter than `MIN_SENTENCE_CHARS` ("네.", "Yes.") is held and spoken with the next one, so the voice does not stop
 * after every word. A sentence that runs past `MAX_SENTENCE_CHARS` without an end is cut at its last comma or space before that.
 * `finish` gives what is left once the reply is over, however short.
 */
export const MIN_SENTENCE_CHARS = 6;
export const MAX_SENTENCE_CHARS = 300;

const END_MARKS = new Set([".", "!", "?", "…", "。", "！", "？"]);
const CLOSERS = new Set(["\"", "'", "”", "’", ")", "]", "」", "』", "】"]);

export class SentenceSplitter {
  private buffer = "";
  /** Where to look for the next end: text before it was already looked at, and a held short piece ends before it. */
  private scanFrom = 0;

  /** Adds the next piece of the reply and returns the sentences it completed, in order. */
  push(text: string): string[] {
    this.buffer += text;
    const sentences: string[] = [];
    for (;;) {
      const end = this.nextEnd();
      if (end === undefined) break;
      const piece = this.buffer.slice(0, end);
      if (spokenLength(piece) < MIN_SENTENCE_CHARS) {
        // Too short to speak alone: keep it and look for the next end after it.
        this.scanFrom = end;
        continue;
      }
      this.take(end, sentences);
    }
    while (this.buffer.length > MAX_SENTENCE_CHARS) this.take(forcedCut(this.buffer), sentences);
    return sentences;
  }

  /** The rest of the reply, once it has ended. */
  finish(): string[] {
    const sentences: string[] = [];
    this.take(this.buffer.length, sentences);
    return sentences;
  }

  private take(end: number, into: string[]): void {
    const sentence = cleanSpoken(this.buffer.slice(0, end));
    this.buffer = this.buffer.slice(end);
    this.scanFrom = 0;
    if (sentence !== "") into.push(sentence);
  }

  /** The index just past the next sentence end at or after `scanFrom`, or nothing while the end is not certain yet. */
  private nextEnd(): number | undefined {
    const text = this.buffer;
    for (let index = this.scanFrom; index < text.length; index += 1) {
      const char = text[index] as string;
      if (char === "\n") return index + 1;
      if (!END_MARKS.has(char)) continue;
      let after = index + 1;
      while (after < text.length && (END_MARKS.has(text[after] as string) || CLOSERS.has(text[after] as string))) after += 1;
      // The text so far ends on the mark: whether a space follows is not known yet.
      if (after >= text.length) return undefined;
      if (/\s/u.test(text[after] as string)) return after;
      index = after - 1;
    }
    return undefined;
  }
}

/** Cuts a long run at its last comma, or else its last space, before the limit; at the limit when it has neither. */
function forcedCut(text: string): number {
  const head = text.slice(0, MAX_SENTENCE_CHARS);
  const comma = Math.max(head.lastIndexOf(", "), head.lastIndexOf("，"), head.lastIndexOf("、"));
  if (comma > MAX_SENTENCE_CHARS / 3) return comma + 1;
  const space = head.lastIndexOf(" ");
  if (space > MAX_SENTENCE_CHARS / 3) return space + 1;
  return MAX_SENTENCE_CHARS;
}

function spokenLength(text: string): number {
  return [...cleanSpoken(text)].length;
}

/**
 * What a sentence sounds like read aloud. The prompt asks for plain speech; a model that still writes Markdown loses its marks here
 * instead of the voice reading "asterisk" or "hash".
 */
export function cleanSpoken(text: string): string {
  return text
    .split("\n")
    .map((line) => line
      .replace(/^\s*#{1,6}\s+/u, "")
      .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/u, "")
      .replace(/\*\*|__|`/gu, "")
      .replace(/\[([^\]]+)\]\((?:[^)]+)\)/gu, "$1")
      .trim())
    .filter((line) => line !== "")
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
}
