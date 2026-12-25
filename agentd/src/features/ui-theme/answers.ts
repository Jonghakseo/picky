/** What `picky ui-theme-*` is answered (`PickyThemeSettings.swift`): the stored theme, what it changed, and the names a theme may use. */
import type { ThemeDocument } from "../app-settings/shapes.js";
import { hexOf } from "./color.js";
import { STANDARD_PALETTE, themeReport, ThemePalette } from "./palette.js";
import { THEME_IMAGE_SLOTS, THEME_TOKENS } from "./token-table.generated.js";
import { READING_PAIRS, type ThemeTokenDefault, type ThemeTokenDefinition } from "./token-table.js";

/** The theme as `picky ui-theme-apply` takes it again. */
export function themeValue(document: ThemeDocument | null): Omit<ThemeDocument, "images"> & { images?: ThemeDocument["images"] } | null {
  if (!document) return null;
  const { images, ...rest } = document;
  return Object.keys(images).length === 0 ? rest : { ...rest, images };
}

export function themeReportAnswer(document: ThemeDocument | null): Record<string, unknown> {
  const report = themeReport(document, new ThemePalette(document));
  return {
    name: report.name ?? null,
    customized: report.customized,
    tokenCount: THEME_TOKENS.length,
    imageCount: THEME_IMAGE_SLOTS.length,
    images: Object.entries(report.images).sort(([a], [b]) => (a < b ? -1 : 1)).map(([slot, { file, rendering }]) => ({ slot, kind: file === undefined ? "symbol" : "file", rendering })),
    lowContrast: report.lowContrast.map(({ foreground, background, appearance, ratio, minimum }) => ({ foreground, background, appearance, ratio: Math.round(ratio * 100) / 100, recommended: minimum })),
    lookAlike: report.lookAlikes,
    partlyChanged: report.partialFamilies,
  };
}

/** All `picky ui-theme-show` and `picky ui-theme-tokens` need, in one answer. */
export function themeLists(document: ThemeDocument | null): Record<string, unknown> {
  return { theme: themeReportAnswer(document), tokens: themeTokens(new ThemePalette(document)), imageSlots: themeImageSlots(document) };
}

function themeImageSlots(document: ThemeDocument | null): Record<string, unknown>[] {
  return THEME_IMAGE_SLOTS.map((slot) => ({ ...slot, customized: document?.images[slot.key] !== undefined }));
}

function themeTokens(palette: ThemePalette): Record<string, unknown>[] {
  const readOn = new Map<string, string[]>();
  const carries = new Map<string, string[]>();
  for (const { text, backgrounds } of READING_PAIRS) {
    readOn.set(text, [...(readOn.get(text) ?? []), backgrounds[0]!]);
    carries.set(backgrounds[0]!, [...(carries.get(backgrounds[0]!) ?? []), text]);
  }
  return THEME_TOKENS.map((token) => {
    const { key, group, roles, summary } = token;
    const follows = followsText(token);
    return {
      token: key, group, kind: roles[0]!.kind, summary,
      light: hexOf(palette.color(key, "light")), dark: hexOf(palette.color(key, "dark")),
      defaultLight: hexOf(STANDARD_PALETTE.color(key, "light")), defaultDark: hexOf(STANDARD_PALETTE.color(key, "dark")),
      customized: palette.isCustomized(key, "light") || palette.isCustomized(key, "dark"),
      ...(follows === undefined ? {} : { follows }),
      ...(readOn.has(key) ? { readOn: readOn.get(key) } : {}),
      ...(carries.has(key) ? { carries: carries.get(key) } : {}),
    };
  });
}

/** "surface2 at 55% opacity"; undefined for a color with a value of its own. */
function followsText({ light, dark }: ThemeTokenDefinition): string | undefined {
  if (!("follows" in light) || !("follows" in dark)) return undefined;
  const percent = ({ alpha }: ThemeTokenDefault): string => `${Math.round(alpha * 100)}%`;
  const one = (base: { follows: string; alpha: number }): string => (base.alpha === 1 ? base.follows : `${base.follows} at ${percent(base)} opacity`);
  if (light.follows !== dark.follows) return `${one(light)} in light appearance and ${one(dark)} in dark`;
  return light.alpha === dark.alpha ? one(light) : `${light.follows} at ${percent(light)} opacity in light appearance and ${percent(dark)} in dark`;
}
