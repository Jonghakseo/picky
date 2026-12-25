/** The images a user theme may replace (`PickyThemeGlyph`): the mascot's faces and the Pickle. */
import type { JSX } from "preact";
import { ThemePicture, useThemeImage } from "../../desktop/ThemePicture";
import type { ThemeImageSlot } from "../../desktop/theme-tokens";
import { Mark, type MarkName } from "../../icon/Mark";
import { PickleGlyph } from "../../room/icons";

export { ThemeImages } from "../../desktop/ThemePicture";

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
  const shape = useThemeImage(slot, isSilhouette);
  if (shape) return <ThemePicture slot={slot} width={size} height={size} shape={shape} class="ov-theme-image" />;
  return slot === "pickle" ? <PickleGlyph size={size} /> : <Mark name={OWN[slot]} size={size} />;
}
