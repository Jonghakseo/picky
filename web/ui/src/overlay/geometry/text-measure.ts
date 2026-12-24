/**
 * Text sizes for the layouts that must know them before they draw. The pages measure with a canvas and the bundled fonts; tests
 * hand in a ruler of their own.
 */

export interface TextStyle {
  readonly size: number;
  readonly weight: number;
  readonly isItalic?: boolean;
  readonly isCode?: boolean;
}

export interface TextRuler {
  width(text: string, style: TextStyle): number;
  /** The height of one line of the interface font. */
  lineHeight(size: number): number;
}

/** SF Pro's ascent, descent and leading: together 1.178 em, rounded up. The bundled font is drawn in lines of this height. */
export function macLineHeight(size: number): number {
  return Math.ceil(size * 1.178);
}

/** `families`: the CSS lists of the interface and the code font (`--hud-font-family`, `--hud-font-family-mono`). */
export function canvasRuler(families: { readonly ui: string; readonly code: string }): TextRuler {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("no canvas to measure text with");
  const known = new Map<string, number>();
  let font = "";
  return {
    lineHeight: macLineHeight,
    width(text, { size, weight, isItalic = false, isCode = false }) {
      const next = `${isItalic ? "italic " : ""}${weight} ${size}px ${isCode ? families.code : families.ui}`;
      const key = `${next}\n${text}`;
      const cached = known.get(key);
      if (cached !== undefined) return cached;
      if (next !== font) context.font = font = next;
      const { width } = context.measureText(text);
      // Replies come and go; what is on screen fits many times over.
      if (known.size > 4_000) known.clear();
      known.set(key, width);
      return width;
    },
  };
}

/** The page's own fonts, read once they are loaded (`document.fonts.ready`). */
export function pageRuler(): TextRuler {
  const style = getComputedStyle(document.documentElement);
  return canvasRuler({ ui: style.getPropertyValue("--hud-font-family"), code: style.getPropertyValue("--hud-font-family-mono") });
}

export interface WrapOptions {
  readonly lineSpacing: number;
  /** Runs of spaces keep their width. */
  readonly keepsSpaces?: boolean;
}

/**
 * Greedy wrapping at spaces, Korean too, as the Mac draws it. A word wider than the line runs on over more lines. Text that would
 * break inside a word (Chinese, Japanese) is only ever estimated too tall, never too short.
 */
export function wrappedSize(text: string, style: TextStyle, width: number, ruler: TextRuler, { lineSpacing, keepsSpaces = true }: WrapOptions): { width: number; height: number; lines: number } {
  const space = ruler.width(" ", style);
  const limit = Math.max(1, width);
  let [lines, widest] = [0, 0];
  for (const paragraph of text.split("\n")) {
    lines += 1;
    let [current, gap] = [0, space];
    for (const word of paragraph.split(" ")) {
      if (word === "") {
        if (keepsSpaces) gap += space;
        continue;
      }
      const wordWidth = Math.ceil(ruler.width(word, style));
      if (current > 0 && current + gap + wordWidth <= limit) current += gap + wordWidth;
      else {
        if (current > 0) lines += 1;
        const extra = Math.max(0, Math.ceil(wordWidth / limit) - 1);
        lines += extra;
        current = wordWidth - extra * limit;
        if (extra > 0) widest = limit;
      }
      widest = Math.max(widest, Math.min(current, limit));
      gap = space;
    }
  }
  return { width: Math.ceil(widest), height: lines * ruler.lineHeight(style.size) + (lines - 1) * lineSpacing, lines };
}
