/**
 * Buffers clean assistant prose until a speakable sentence boundary is available.
 * Inline visual DSL has already been removed before text reaches this policy.
 */
/**
 * What stood between a sentence and the text before it in the source: a blank line, one line
 * break, plain spaces, or nothing (a fullwidth full stop needs no space after it).
 */
export type NarrationLeadingBreak = "paragraph" | "line" | "space" | "none";

export interface NarrationSentence {
  text: string;
  /**
   * The app joins the sentences it shows with this, so the text that accumulates while a reply
   * streams wraps like the final reply that replaces it.
   */
  leadingBreak: NarrationLeadingBreak;
}

export class NarrationSentenceChunker {
  private pending = "";
  /** Nothing precedes the first sentence of a stream, so it reports the default break. */
  private atStart = true;

  feed(text: string): string[] {
    return this.feedSentences(text).map((sentence) => sentence.text);
  }

  finish(): string[] {
    return this.finishSentences().map((sentence) => sentence.text);
  }

  feedSentences(text: string): NarrationSentence[] {
    this.pending += text;
    return this.takeCompletedSentences();
  }

  finishSentences(): NarrationSentence[] {
    const sentences = this.takeCompletedSentences();
    const trailing = this.toSentence(this.pending);
    this.pending = "";
    this.atStart = true;
    return trailing ? [...sentences, trailing] : sentences;
  }

  reset(): void {
    this.pending = "";
    this.atStart = true;
  }

  private takeCompletedSentences(): NarrationSentence[] {
    const sentences: NarrationSentence[] = [];
    for (let index = 0; index < this.pending.length; index += 1) {
      if (!isSentenceTerminator(this.pending, index)) continue;
      let boundary = index + 1;
      while (boundary < this.pending.length && isClosingPunctuation(this.pending[boundary]!)) boundary += 1;
      if (requiresTrailingWhitespace(this.pending[index]!)) {
        // An ASCII '.', '!' or '?' only ends a sentence when whitespace follows,
        // so a mid-token dot like "schema.gql" is not treated as a break. When the
        // terminator sits at the buffer edge, wait for more input before deciding.
        if (boundary >= this.pending.length) break;
        if (!isWhitespace(this.pending[boundary]!)) continue;
      }
      const sentence = this.toSentence(this.pending.slice(0, boundary));
      if (sentence) sentences.push(sentence);
      this.pending = this.pending.slice(boundary);
      index = -1;
    }
    return sentences;
  }

  /** `raw` starts with the whitespace that followed the previous sentence. */
  private toSentence(raw: string): NarrationSentence | undefined {
    const text = raw.trim();
    if (!text) return undefined;
    const leading = raw.slice(0, raw.length - raw.trimStart().length);
    const leadingBreak = this.atStart ? "space" : leadingBreakOf(leading);
    this.atStart = false;
    return { text, leadingBreak };
  }
}


function leadingBreakOf(whitespace: string): NarrationLeadingBreak {
  if (!whitespace) return "none";
  const lineBreaks = whitespace.split("\n").length - 1;
  if (lineBreaks >= 2) return "paragraph";
  return lineBreaks === 1 ? "line" : "space";
}

function isSentenceTerminator(text: string, index: number): boolean {
  const character = text[index];
  if (character === ".") {
    // Do not split decimal values such as 3.14.
    return !(isDigit(text[index - 1]) && isDigit(text[index + 1]));
  }
  return character === "!" || character === "?" || character === "。" || character === "！" || character === "？";
}

function isClosingPunctuation(character: string): boolean {
  return character === '"' || character === "'" || character === "”" || character === "’" || character === ")" || character === "]";
}

// Fullwidth CJK terminators are unambiguous full stops, but ASCII '.', '!' and
// '?' also appear inside tokens (URLs, filenames, versions), so they require a
// following whitespace to count as a sentence break.
function requiresTrailingWhitespace(character: string): boolean {
  return character === "." || character === "!" || character === "?";
}

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && /\s/.test(character);
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= "0" && character <= "9";
}

