/**
 * The colors of what a page does not draw and its shell does (windows/shell): a window before its page is there, its title bar, and the
 * icon in the notification area. Nothing here needs a page.
 */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import type { SettingsState } from "../../../client-core/src/page/protocol";
import { themePalette } from "@ui/desktop/theme";

export type Appearance = "light" | "dark";

/** A new install's until the settings are known. It never follows Windows. */
export function appearanceOf(settings: SettingsState | undefined): Appearance {
  return (settings?.app?.values as Partial<AppSettings> | undefined)?.appearance ?? "dark";
}

/** The Mac's `PickyAppearancePanelChrome.windowBackground` for a document window; the Hub's own canvas, which a theme may change, for the Hub. */
export function windowBackground(kind: string, settings: SettingsState | undefined): string {
  const appearance = appearanceOf(settings);
  if (kind !== "hub") return appearance === "dark" ? "#1A1D21" : "#F7F7F7";
  const theme = (settings?.app?.values as Partial<AppSettings> | undefined)?.uiTheme ?? null;
  // A window is opaque: a canvas with some transparency shows its color alone here.
  return themePalette(theme, appearance)["hub.canvas"]!.slice(0, 7);
}

/** `COLORREF`, as Windows takes the color of a title bar. */
export function colorRef(hex: string): number {
  const rgb = parseInt(hex.slice(1), 16);
  return ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >> 16);
}

/** The theme's own icon for the notification area, when client-core found that it can be drawn. A symbol has no file and keeps Picky's icon. */
export function trayImage(settings: SettingsState | undefined): string | undefined {
  const file = (settings?.app?.values as Partial<AppSettings> | undefined)?.uiTheme?.images["logo.menuBar"]?.file;
  return file !== undefined && settings?.themeImages["logo.menuBar"] !== undefined ? file : undefined;
}

/**
 * Always a template: its shape in white or black, whichever the taskbar needs, in the middle of a square of `side` pixels. `bitmap` is
 * blue, green, red, alpha, multiplied, as Electron has it.
 */
export function trayTemplate(bitmap: Uint8Array, { width, height }: { width: number; height: number }, side: number, isTaskbarDark: boolean): Uint8Array {
  const out = new Uint8Array(side * side * 4);
  const [left, top] = [Math.floor((side - width) / 2), Math.floor((side - height) / 2)];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = bitmap[(y * width + x) * 4 + 3]!;
      const at = ((y + top) * side + x + left) * 4;
      out.fill(isTaskbarDark ? alpha : 0, at, at + 3);
      out[at + 3] = alpha;
    }
  }
  return out;
}
