import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { themeImages, themePalette, themeVariables, type ThemeDocument } from "./theme";
import { themableTokens } from "./theme-tokens";

const contract = (name: string) => JSON.parse(readFileSync(new URL(`../../../../contracts/ui-theme/${name}`, import.meta.url), "utf8"));

interface ThemeCase {
  name: string;
  document: ThemeDocument;
  /** Recorded from the Swift theme code (scripts/ui-theme-fixture/run.sh). */
  swift: { changedColors: Record<"light" | "dark", Record<string, string>>; images: Record<string, object> };
}

const cases: ThemeCase[] = contract("theme-documents.json").cases;
const appearances = ["light", "dark"] as const;
const asUrl = (file: string) => `picky-file://theme${encodeURI(file)}`;

/** What tokens.css and desktop-tokens.css draw without a theme, by variable. */
const sheets = ["tokens.css", "desktop-tokens.css"].map((name) => readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8")).join("\n");
function sheetValue(variable: string, appearance: "light" | "dark"): string | undefined {
  const [light, ...dark] = [...sheets.matchAll(new RegExp(`^ +${variable}: ([^;]+);`, "gm"))].map((match) => match[1]);
  return appearance === "dark" ? (dark[0] ?? light) : light;
}

/** `#rrggbb` or `rgba()` as `#RRGGBBAA`. */
function hex(color: string): string {
  const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
  const bytes = parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3]), Math.round(Number(parts[4]) * 255)] : undefined;
  return (bytes ? `#${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}` : `${color}ff`).toUpperCase();
}

describe("a user theme on the web", () => {
  // parity: P26-012, P26-014
  it("starts from Picky's own 105 colors, in the style sheets too", () => {
    const palette = contract("default-palette.json");
    const recorded: Record<string, { light: string; dark: string }> = { ...palette.tokens, ...palette.followers };
    expect(Object.keys(recorded)).toHaveLength(105);
    for (const appearance of appearances) {
      const expected = Object.fromEntries(Object.entries(recorded).map(([key, color]) => [key, color[appearance]]));
      expect(themePalette(null, appearance)).toEqual(expected);
      for (const [key, token] of Object.entries(themableTokens)) expect(hex(sheetValue(token.variable, appearance)!), `${key} ${appearance}`).toBe(expected[key]);
    }
  });

  // parity: P26-015, P26-016, P26-017
  it.each(cases)("changes the colors Swift changes: $name", ({ document, swift }) => {
    for (const appearance of appearances) {
      const standard = themePalette(null, appearance);
      const changed = Object.entries(themePalette(document, appearance)).filter(([key, color]) => color !== standard[key]);
      expect(Object.fromEntries(changed)).toEqual(swift.changedColors[appearance]);
    }
  });

  it.each(cases)("sets exactly the variables of those colors: $name", ({ document, swift }) => {
    for (const appearance of appearances) {
      const expected = new Map(Object.entries(swift.changedColors[appearance]).map(([key, color]) => [themableTokens[key]!.variable, color]));
      const variables = Object.entries(themeVariables(document, appearance, asUrl)).filter(([name]) => !name.startsWith("--picky-image-") && !name.startsWith("--ds-color-disabled-"));
      expect(new Map(variables.map(([name, color]) => [name, hex(color)]))).toEqual(expected);
    }
  });

  it("keeps disabled controls in the theme's text color", () => {
    const variables = themeVariables({ colors: { textPrimary: { light: "#201810" } } }, "light", asUrl);
    expect(variables["--ds-color-disabled-background"]).toBe("rgba(32, 24, 16, 0.12)");
    expect(variables["--ds-color-disabled-text"]).toBe("rgba(32, 24, 16, 0.38)");
    expect(themeVariables({ colors: { textPrimary: { light: "#201810" } } }, "dark", asUrl)).toEqual({});
  });

  // parity: P26-030, P26-031, P26-032
  it.each(cases)("draws the images Swift draws: $name", ({ document, swift }) => {
    expect(themeImages(document)).toEqual(swift.images);
  });

  it("hands image files to the page as addresses, and leaves symbols to the icon set", () => {
    const variables = themeVariables({ images: { "cursor.normal": "/themes/a cat.png", pickle: { symbol: "leaf" } } }, "light", asUrl);
    const picture = 'url("picky-file://theme/themes/a%20cat.png")';
    expect(variables).toEqual(Object.fromEntries(["normal", "blink", "happy", "wink", "startled"].map((mood) => [`--picky-image-cursor-${mood}`, picture])));
  });

  // parity: P26-021
  it("draws what it can of a theme another version stored", () => {
    const stored: ThemeDocument = { colors: { "hub.later": "#112233", accent: "teal", surface1: "#FDF6E3" }, images: { "logo.later": "/themes/x.png" } };
    expect(themePalette(stored, "light").accent).toBe(themePalette(null, "light").accent);
    expect(themePalette(stored, "light").surface1).toBe("#FDF6E3FF");
    expect(Object.keys(themeVariables(stored, "light", asUrl)).sort()).toEqual(
      ["--ds-color-card-background", "--ds-color-composer-background", "--ds-color-dock-shell-scrim", "--ds-color-surface1"]);
  });
});
