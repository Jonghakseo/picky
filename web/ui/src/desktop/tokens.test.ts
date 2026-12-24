import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { themableTokens, themeImageSlots } from "./theme-tokens";
import { hubTokens } from "./tokens/hub";
import { dockSizeTokens, hudTokens } from "./tokens/hud";
import { desktopTokenNames } from "./tokens/names";
import { quickInputTokens } from "./tokens/quick-input";
import { appTokens, floatingChromeTokens, toggleTokens } from "./tokens/shared";

const css = (name: string) => readFileSync(new URL(`../styles/${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The variables one rule declares. */
function declarations(sheet: string, selector: string): Map<string, string> {
  const start = sheet.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = sheet.slice(sheet.indexOf("{", start) + 1, sheet.indexOf("}", start));
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));
}

const desktop = css("desktop-tokens.css");
const root = declarations(desktop, ":root");
const kebab = (name: string) => name.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, "-").toLowerCase();

type Leaf = number | boolean | string | ((fontScale: number) => number);

function leaves(tree: object, name: string): [string, Leaf][] {
  return Object.entries(tree).flatMap(([key, value]) => (typeof value === "object" ? leaves(value, `${name}-${kebab(key)}`) : [[`${name}-${kebab(key)}`, value as Leaf] as [string, Leaf]]));
}

/** What the browser computes for a generated length, duration or number at one font scale, without its unit. */
function computed(value: string, fontScale: number): number {
  const script = value
    .replaceAll("var(--hud-font-scale)", String(fontScale))
    .replace(/(\d)(px|ms)\b/g, "$1")
    .replace(/^calc/, "");
  const round = (mode: string, a: number, step: number) => (mode === "up" ? Math.ceil : mode === "down" ? Math.floor : Math.round)(a / step) * step;
  return new Function("round", "max", "min", "up", "down", "nearest", `return ${script};`)(round, Math.max, Math.min, "up", "down", "nearest") as number;
}

function expectSameValue(name: string, value: Leaf, declared: string | undefined) {
  expect(declared, `${name} is not in desktop-tokens.css`).toBeDefined();
  if (typeof value === "string") expect(declared, name).toBe(value);
  else if (typeof value === "function") for (const scale of [0.9, 1, 1.1, 1.3]) expect(computed(declared!, scale), `${name} at ${scale}`).toBeCloseTo(value(scale), 6);
  else expect(computed(declared!, 1), name).toBeCloseTo(Number(value), 6);
}

const groups = { "--picky-hud": hudTokens, "--picky-hub": hubTokens, "--picky-quick-input": quickInputTokens, "--picky-floating-chrome": floatingChromeTokens, "--picky-toggle": toggleTokens, "--picky-app": appTokens };
const codeValues = Object.entries(groups).flatMap(([prefix, tree]) => leaves(tree, prefix));

describe("desktop tokens", () => {
  it("names every variable of the style sheet, and no other", () => {
    expect([...desktopTokenNames].sort()).toEqual([...root.keys()].sort());
  });

  it("gives code the value the style sheet draws with", () => {
    for (const [name, value] of codeValues) expectSameValue(name, value, root.get(name));
  });

  it("gives code every number of the style sheet", () => {
    const known = new Set([...codeValues.map(([name]) => name), ...leaves(dockSizeTokens.m, "--picky-hud-dock").map(([name]) => name)]);
    // What is left has no use as a number: a color, a shadow, an image.
    const missing = [...root].filter(([name, value]) => !known.has(name) && /^(-?[\d.]+(px|ms)?|calc\(.*\))$/.test(value));
    expect(missing).toEqual([]);
  });

  // parity: P05-110
  it("lays the dock's rows out by its size and lets them grow, never shrink, with the font scale", () => {
    const rows = (size: "s" | "m" | "l", scale: number) => dockSizeTokens[size].rowHeight(scale);
    expect([rows("s", 1), rows("m", 1), rows("l", 1)]).toEqual([27, 28, 38]);
    expect([rows("s", 0.9), rows("m", 0.9), rows("l", 0.9)]).toEqual([27, 28, 38]);
    expect([rows("s", 1.3), rows("m", 1.3), rows("l", 1.3)]).toEqual([36, 37, 50]);
    expect([dockSizeTokens.s.rowGlyphSide, dockSizeTokens.m.rowGlyphSide, dockSizeTokens.l.rowGlyphSide]).toEqual([15, 15, 16]);
    expect([dockSizeTokens.s.showsRowDetailLine, dockSizeTokens.m.showsRowDetailLine, dockSizeTokens.l.showsRowDetailLine]).toEqual([false, false, true]);
    for (const size of ["s", "m", "l"] as const) {
      expect(dockSizeTokens[size].rowSpacing).toBe(3);
      expect(dockSizeTokens[size].groupHeaderHeight(1)).toBe(26);
    }
  });

  it("draws each dock size with the values code lays out with, also for a dock inside one of another size", () => {
    for (const [size, tokens] of Object.entries(dockSizeTokens)) {
      const rule = declarations(desktop, `[data-dock-size="${size}"]`);
      for (const [name, value] of leaves(tokens, "--picky-hud-dock")) expectSameValue(`${name} at ${size}`, value, rule.get(name) ?? root.get(name));
      expect([...rule.keys()]).toEqual([...declarations(desktop, '[data-dock-size="s"]').keys()]);
    }
  });

  it("only refers to variables that a desktop page has", () => {
    const declared = new Set([...declarations(css("tokens.css"), ":root").keys(), ...root.keys()]);
    const used = [...desktop.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!);
    expect(used.filter((name) => !declared.has(name))).toEqual([]);
    const themed = [...Object.values(themableTokens), ...Object.values(themeImageSlots)].map((token) => token.variable);
    expect(themed.filter((name) => !declared.has(name))).toEqual([]);
  });

  it("sets the fonts the text roles of tokens.css draw with", () => {
    const roles = declarations(css("tokens.css"), ":root");
    const fonts = declarations(css("desktop-fonts.css"), ":root");
    const families = new Set([...roles.values()].flatMap((value) => value.match(/--hud-font-family[\w-]*/g) ?? []));
    expect([...families].filter((name) => !fonts.has(name))).toEqual([]);
    expect(fonts.get("--picky-font-ui")).toMatch(/^"Pretendard Variable", "Segoe UI/);
    expect(fonts.get("--picky-font-code")).toMatch(/^"D2Coding", .*monospace$/);
  });
});
