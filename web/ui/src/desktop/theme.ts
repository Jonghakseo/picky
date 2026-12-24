/**
 * Draws a user theme: turns a theme document into values for the CSS variables of tokens.css and desktop-tokens.css.
 *
 * This is not a validator. The document has passed Picky's own checks (`PickyThemeValidator`) before a page sees it; here
 * a color name this build does not know is skipped, as `PickyThemePalette` does, so a stored theme of another version
 * still draws what it can.
 *
 * What a CSS variable cannot carry, and who draws it instead:
 * - `symbol` images name an SF Symbol. `themeImages` hands the name on; the icon set decides what it draws.
 * - `logo.menuBar` is the tray icon, always a template. The shell draws it and tints it for the taskbar.
 * - `rendering: "original"` or `"template"` picks between an image and a tinted mask, which are different CSS properties.
 *   `themeImages` says which. A silhouette (the mascot's glow) is a mask in both cases (parity row P26-036).
 * - Surfaces outside the page: the title bar and window background take their color from the shell.
 */
import { derivedColors, themableTokens, themeImageSlots, type ThemeImageSlot, type ThemeTokenDefault } from "./theme-tokens";

export type ThemeAppearance = "light" | "dark";

/** A theme as Picky stores it (`PickyThemeDocument`). */
export interface ThemeDocument {
  schemaVersion?: number;
  name?: string;
  colors?: Readonly<Record<string, string | { light?: string; dark?: string }>>;
  images?: Readonly<Record<string, string | { file?: string; symbol?: string; rendering?: "template" | "original" }>>;
}

export interface ThemeImage {
  file?: string;
  /** An SF Symbol name. */
  symbol?: string;
  rendering: "template" | "original";
}

interface Color {
  /** `#rrggbb`. */
  rgb: string;
  alpha: number;
}

/** `#RRGGBB` or `#RRGGBBAA`, the only two forms a theme may use. */
function parseColor(text: string | undefined): Color | undefined {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text?.trim() ?? "");
  if (!match) return undefined;
  return { rgb: `#${match[1]!.toLowerCase()}`, alpha: match[2] ? parseInt(match[2], 16) / 255 : 1 };
}

function resolvePalette(document: ThemeDocument | null, appearance: ThemeAppearance): Map<string, Color> {
  const palette = new Map<string, Color>();
  const resolve = (key: string): Color => {
    const known = palette.get(key);
    if (known) return known;
    const entry = document?.colors?.[key];
    const color = parseColor(typeof entry === "string" ? entry : entry?.[appearance]) ?? standard(themableTokens[key]![appearance]);
    palette.set(key, color);
    return color;
  };
  const standard = (value: ThemeTokenDefault): Color => {
    if ("color" in value) return { rgb: value.color, alpha: value.alpha };
    const base = resolve(value.follows);
    return { rgb: base.rgb, alpha: base.alpha * value.alpha };
  };
  for (const key of Object.keys(themableTokens)) resolve(key);
  return palette;
}

/** Every themable color as `#RRGGBBAA`, by its name in a theme document; `null` is Picky's own look. */
export function themePalette(document: ThemeDocument | null, appearance: ThemeAppearance): Record<string, string> {
  const hex = ({ rgb, alpha }: Color) => `${rgb}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`.toUpperCase();
  return Object.fromEntries([...resolvePalette(document, appearance)].map(([key, color]) => [key, hex(color)]));
}

function cssColor({ rgb, alpha }: Color): string {
  if (alpha >= 1) return rgb;
  const [red, green, blue] = [1, 3, 5].map((start) => parseInt(rgb.slice(start, start + 2), 16));
  return `rgba(${red}, ${green}, ${blue}, ${Number(alpha.toFixed(4))})`;
}

/**
 * The CSS variables a theme changes, for the root element's inline style. The page sets them again when the appearance or
 * the theme changes and removes the ones that are gone. `imageUrl` turns the path of a stored theme image into an address
 * the page may load; the shell knows it.
 */
export function themeVariables(document: ThemeDocument | null, appearance: ThemeAppearance, imageUrl: (file: string) => string): Record<string, string> {
  const variables: Record<string, string> = {};
  const standard = resolvePalette(null, appearance);
  const palette = resolvePalette(document, appearance);
  const changed = (key: string) => {
    const before = standard.get(key)!;
    const after = palette.get(key)!;
    return before.rgb !== after.rgb || before.alpha !== after.alpha;
  };
  for (const [key, token] of Object.entries(themableTokens)) {
    if (changed(key)) variables[token.variable] = cssColor(palette.get(key)!);
  }
  for (const { variable, follows, alpha } of derivedColors) {
    const base = palette.get(follows)!;
    if (changed(follows)) variables[variable] = cssColor({ rgb: base.rgb, alpha: base.alpha * alpha });
  }
  for (const [slot, image] of Object.entries(themeImages(document))) {
    if (image.file) variables[themeImageSlots[slot as ThemeImageSlot].variable] = `url(${JSON.stringify(imageUrl(image.file))})`;
  }
  return variables;
}

/** The image each slot draws under the theme, borrowed ones included. A slot that is missing draws Picky's own. */
export function themeImages(document: ThemeDocument | null): Partial<Record<ThemeImageSlot, ThemeImage>> {
  const images: Partial<Record<ThemeImageSlot, ThemeImage>> = {};
  for (const [slot, { fallback }] of Object.entries(themeImageSlots) as [ThemeImageSlot, { fallback: string | null }][]) {
    const source = document?.images?.[slot] ?? (fallback ? document?.images?.[fallback] : undefined);
    if (source) images[slot] = typeof source === "string" ? { file: source, rendering: "template" } : { ...source, rendering: source.rendering ?? "template" };
  }
  return images;
}
