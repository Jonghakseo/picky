/** From the value of `picky settings-set ui.theme` to a theme that can be stored (`PickyThemeSettings.document`). */
import type { ThemeDocument } from "../app-settings/shapes.js";
import { SettingsControlError } from "../settings/settings-control-broker.js";
import { ThemeRefusal } from "./document.js";
import type { ThemeImageLibrary } from "./image-library.js";
import { validateTheme } from "./palette.js";

const STANDARD_LOOK_WORDS: ReadonlySet<string> = new Set(["default", "reset", "none"]);

/** `null` is Picky's own look. A theme is checked in full and its images are copied; nothing is copied for one that is refused. */
export async function storableTheme(value: unknown, images: Pick<ThemeImageLibrary, "importing">): Promise<ThemeDocument | null> {
  if (value === null || (typeof value === "string" && STANDARD_LOOK_WORDS.has(value.toLowerCase()))) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new SettingsControlError("UI_THEME_INVALID", "ui.theme takes a theme object, or \"default\" for Picky's own look.");
  try {
    return await images.importing(validateTheme(value));
  } catch (error) {
    if (error instanceof ThemeRefusal) throw new SettingsControlError("UI_THEME_INVALID", `The theme was not applied.\n${error.message}`);
    throw error;
  }
}
