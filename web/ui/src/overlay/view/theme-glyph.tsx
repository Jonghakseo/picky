/** The images a user theme may replace (`PickyThemeGlyph`): the mascot's faces and the Pickle. */
import { createContext, type JSX } from "preact";
import { useContext } from "preact/hooks";
import type { ThemeImage } from "../../desktop/theme";
import { themeImageSlots, type ThemeImageSlot } from "../../desktop/theme-tokens";
import { Icon, isSymbolName } from "../../icon/Icon";
import { Mark, type MarkName } from "../../icon/Mark";
import { css } from "./css";
import { PickleGlyph } from "../../room/icons";

/** `themeImages(document)`. The page also puts the files in the CSS variables of `themeVariables`. */
export const ThemeImages = createContext<Partial<Record<ThemeImageSlot, ThemeImage>>>({});

export type GlyphSlot = Extract<ThemeImageSlot, `cursor.${string}` | "pickle">;

const OWN: Readonly<Record<Exclude<GlyphSlot, "pickle">, MarkName>> = {
  "cursor.normal": "PickyCursorNormal",
  "cursor.blink": "PickyCursorBlink",
  "cursor.happy": "PickyCursorHappy",
  "cursor.wink": "PickyCursorWink",
  "cursor.startled": "PickyCursorStartled",
};

/** Takes the text color. A theme's image in its own colors does not, unless only its outline is asked for (`isSilhouette`). */
export function ThemeGlyph({ slot, size, isSilhouette = false }: { slot: GlyphSlot; size: number; isSilhouette?: boolean }): JSX.Element {
  const image = useContext(ThemeImages)[slot];
  if (image?.file) {
    const source = `var(${themeImageSlots[slot].variable})`;
    const isMask = isSilhouette || image.rendering === "template";
    const shape = isMask ? { maskImage: source, maskSize: "contain", maskRepeat: "no-repeat", maskPosition: "center", backgroundColor: "currentColor" } : { backgroundImage: source, backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center" };
    return <span class="ov-theme-image" aria-hidden="true" style={css({ width: size, height: size, ...shape })} />;
  }
  if (image?.symbol && isSymbolName(image.symbol)) return <Icon name={image.symbol} size={size} />;
  return slot === "pickle" ? <PickleGlyph size={size} /> : <Mark name={OWN[slot]} size={size} />;
}
