/** Draws an image of the user's theme (`PickyThemeGlyph`), or nothing where the theme has none, so the caller shows Picky's own. */
import { createContext, type JSX } from "preact";
import { useContext } from "preact/hooks";
import { type GlyphDrawing, nearestGrid } from "../icon/Glyph";
import { isSymbolName } from "../icon/Icon";
import { SYMBOLS } from "../icon/symbols.generated";
import type { ThemeImage } from "./theme";
import { themeImageSlots, type ThemeImageSlot } from "./theme-tokens";

/** `themeImages(document)`. The page also puts the files in the CSS variables of `themeVariables`. */
export const ThemeImages = createContext<Partial<Record<ThemeImageSlot, ThemeImage>>>({});

export type ThemeImageShape = "template" | "original";

/** How a slot is drawn under the theme; undefined for Picky's own image. A silhouette takes the tint whatever its colors are. */
export function useThemeImage(slot: ThemeImageSlot, isSilhouette = false): ThemeImageShape | undefined {
  const image = useContext(ThemeImages)[slot];
  if (!image?.file) return undefined;
  return isSilhouette ? "template" : image.rendering;
}

export interface ThemePictureProps {
  slot: ThemeImageSlot;
  width: number;
  height: number;
  shape: ThemeImageShape;
  class?: string;
}

/** Fitted into its box. A template takes the text color. */
export function ThemePicture({ slot, width, height, shape, class: className }: ThemePictureProps): JSX.Element {
  const placed = `var(${themeImageSlots[slot].variable}) center / contain no-repeat`;
  return <span class={className} aria-hidden="true" style={{ display: "block", width: `${width}px`, height: `${height}px`, ...(shape === "template" ? { background: "currentColor", mask: placed } : { background: placed }) }} />;
}

/** An SF Symbol as an image of its own, so a theme's symbol is drawn like a theme's file. Undefined for one without an icon. */
export function symbolAddress(name: string): string | undefined {
  if (!isSymbolName(name)) return undefined;
  const { regular, filled }: GlyphDrawing = SYMBOLS[name];
  const grids = regular ?? filled!;
  const grid = nearestGrid(grids, 24);
  const paths = grids[grid as keyof typeof grids]!.map((data) => `<path d="${data}"/>`).join("");
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}">${paths}</svg>`)}`;
}
