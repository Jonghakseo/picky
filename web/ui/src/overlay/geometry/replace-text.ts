/** Where and how large a translation is drawn over the original: `PickyReplaceTextFitPolicy`. */
import type { ReplaceTextStyle } from "@picky/client-core/interaction/interaction-state";
import type { Rect } from "./rect";
import { midX } from "./rect";
import { wrappedSize, type TextRuler, type TextStyle } from "./text-measure";

/** A translation may shrink to this part of the original's size before its box grows. */
const MINIMUM_SCALE = 0.75;
const MINIMUM_SIZE = 10;
const STEP = 0.5;
export const REPLACE_PADDING = 2;

export interface ReplaceTextLayout {
  /** Always covers the original. */
  readonly frame: Rect;
  readonly fontSize: number;
  readonly lineSpacing: number;
  readonly isSingleLine: boolean;
}

export function replaceFont(size: number, style: ReplaceTextStyle): TextStyle {
  return { size, weight: style.isSemibold ? 600 : 400 };
}

/**
 * One line (a button, a title) stays one line: it widens into the same background, then shrinks, and only then runs past it. A
 * paragraph keeps its width: it wraps, shrinks, and only then grows downward.
 */
export function fitReplaceText(text: string, rect: Rect, style: ReplaceTextStyle, ruler: TextRuler): ReplaceTextLayout {
  const floor = Math.min(style.fontSize, Math.max(MINIMUM_SIZE, Math.round(style.fontSize * MINIMUM_SCALE)));
  let size = style.fontSize;
  if (style.lineCount <= 1 && !text.includes("\n")) {
    const room = style.isCentered ? Math.min(style.leadingRoom, style.trailingRoom) * 2 : style.trailingRoom;
    const limit = rect.width + Math.max(0, room - 4);
    const natural = (): number => Math.ceil(ruler.width(text, replaceFont(size, style))) + REPLACE_PADDING * 2;
    while (natural() > limit && size - STEP >= floor) size -= STEP;
    const width = Math.max(rect.width, natural());
    return { frame: { ...rect, x: style.isCentered ? midX(rect) - width / 2 : rect.x, width }, fontSize: size, lineSpacing: 0, isSingleLine: true };
  }
  for (;;) {
    const lineHeight = ruler.lineHeight(size);
    const lineSpacing = Math.max(0, ((style.linePitch ?? lineHeight) * size) / style.fontSize - lineHeight);
    const { height } = wrappedSize(text, replaceFont(size, style), Math.max(1, rect.width - REPLACE_PADDING * 2), ruler, { lineSpacing, keepsSpaces: false });
    const fits = height <= rect.height + 1;
    if (fits || size - STEP < floor) return { frame: fits ? rect : { ...rect, height: Math.ceil(height + 4) }, fontSize: size, lineSpacing, isSingleLine: false };
    size -= STEP;
  }
}
