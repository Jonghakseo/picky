/** Drawings and a ruler for tests: every character is 0.55 em wide, Hangul 0.9 em. */
import type { OverlayDrawing, OverlayPointer } from "@picky/client-core/voice/overlay-state";
import { macLineHeight, type TextRuler } from "../geometry/text-measure";

export function drawing(changes: Partial<OverlayDrawing>): OverlayDrawing {
  return { id: "drawing", shape: "rect", spotlight: false, visualStyle: { palette: "actionBlue", keyline: "light" }, ...changes };
}

export function pointer(changes: Partial<OverlayPointer>): OverlayPointer {
  return { id: "p", at: { x: 700, y: 400 }, label: "Here", seconds: 1, returnsToCursor: true, parksAtTarget: false, ...changes };
}

export const plainRuler: TextRuler = {
  lineHeight: macLineHeight,
  width: (text, { size, weight }) => [...text].reduce((sum, character) => sum + (/[ㄱ-힣]/.test(character) ? 0.9 : 0.55), 0) * size * (weight >= 600 ? 1.04 : 1),
};
