import { readFileSync, readdirSync } from "node:fs";
import type { VNode } from "preact";
import { describe, expect, it } from "vitest";

import { generateIcons } from "../../tools/icon/build-icons.mjs";
import { compareWithMap } from "../../tools/icon/check-map.mjs";
import { readMap, scanMacApp, symbolsInSwift } from "../../tools/icon/scan-symbols.mjs";
import { IconSprite } from "../icons";
import { Glyph, type GlyphDrawing } from "./Glyph";
import { trash } from "./glyphs.generated";
import { Icon, isSymbolName, type SymbolName } from "./Icon";
import { Mark } from "./Mark";
import { SYMBOLS } from "./symbols.generated";

interface MapEntry {
  fluent?: string;
  custom?: string;
  style: "regular" | "filled";
  heavy?: boolean;
}

const map = readMap();
const entries = Object.entries(map.symbols as Record<string, MapEntry>);
const drawings: Record<string, GlyphDrawing> = SYMBOLS;

/** The `<svg>` an icon renders, with the path data in it. */
function svgOf(vnode: VNode | null) {
  let node = vnode as VNode<Record<string, unknown>>;
  while (typeof node.type === "function") node = (node.type as (props: unknown) => VNode<Record<string, unknown>>)(node.props);
  const children = [node.props.children].flat(2) as VNode<{ d: string }>[];
  return { type: node.type, props: node.props, paths: children.filter(Boolean).map((child) => child.props.d) };
}

const icon = (name: string, props: object = {}) => svgOf(Icon({ name: name as SymbolName, ...props }));

describe("icon map", () => {
  // Reads every Swift file of the Mac app: about a second on macOS, more than the default 5 s on Windows under antivirus.
  it("covers every icon of the Mac app", () => {
    expect(compareWithMap(scanMacApp(map), map).missing).toEqual([]);
  }, 60_000);

  it("matches the generated modules, so a changed map or a bumped package cannot be forgotten", () => {
    for (const [name, text] of Object.entries(generateIcons(map))) {
      expect(readFileSync(new URL(name, import.meta.url), "utf8") === text, `${name} is out of date; run node web/ui/tools/icon/build-icons.mjs`).toBe(true);
    }
  });

  it("draws every symbol in its style, and heavy ones and those with a .fill twin in both", () => {
    const wrong = entries.filter(([name, entry]) => {
      const drawing = drawings[name];
      const both = entry.style === "regular" && (entry.heavy === true || `${name}.fill` in map.symbols);
      const drawn = (style: "regular" | "filled") => Object.values(drawing?.[style] ?? {}).some((paths) => paths.length > 0);
      return !drawn(entry.style) || drawn(entry.style === "regular" ? "filled" : "regular") !== both;
    });
    expect(wrong.map(([name]) => name)).toEqual([]);
  });

  it("maps filled symbols to filled drawings", () => {
    expect(entries.filter(([name, entry]) => /\.fill(\.|$)/.test(name) && entry.style !== "filled").map(([name]) => name)).toEqual([]);
  });

  it("uses every drawing made for Picky, and each entry has one source", () => {
    const files = readdirSync(new URL("../../icon/custom/", import.meta.url)).map((file) => file.replace(/\.svg$/, ""));
    expect(files.sort()).toEqual(entries.flatMap(([, entry]) => entry.custom ?? []).sort());
    expect(entries.filter(([, entry]) => Boolean(entry.fluent) === Boolean(entry.custom)).map(([name]) => name)).toEqual([]);
  });
});

describe("symbol scan", () => {
  const names = (source: string, system?: string[]) =>
    symbolsInSwift(source, { mapped: (name: string) => name === "bold", system: system && ((name: string) => system.includes(name)), ignored: (name: string) => name === "key" }).map((use: { name: string }) => use.name);

  it("finds names in arguments, helpers, switches and conditionals without macOS's list", () => {
    expect(names('Image(systemName: open ? "chevron.down" : "chevron.right")')).toEqual(["chevron.down", "chevron.right"]);
    expect(names('Label("Open", systemImage: "sparkles")')).toEqual(["sparkles"]);
    expect(names('NSImage(systemSymbolName: "new.symbol", accessibilityDescription: nil)')).toEqual(["new.symbol"]);
    expect(names('var statusSymbol: String {\n  switch state {\n  case .done: "checkmark.circle"\n  }\n}')).toEqual(["checkmark.circle"]);
    expect(names('let icon = failed\n  ? "xmark.circle"\n  : "clock.fill"')).toEqual(["xmark.circle", "clock.fill"]);
  });

  it("ignores comments, messages, translation keys and interpolated text around a symbol", () => {
    expect(names('// Image(systemName: "old.symbol")\n/* icon: "older.symbol" */')).toEqual([]);
    expect(names('PickyHubButton(title: "some.catalog.key", systemImage: "plus.circle")')).toEqual(["plus.circle"]);
    expect(names('let icon = "\\(name).circle"')).toEqual([]);
    expect(names('Text("a \\(Image(systemName: "bolt.fill")) b")')).toEqual(["bolt.fill"]);
  });

  it("finds a name passed another way when macOS or the map knows it, except words declared not to be symbols", () => {
    const source = 'let rows = [(.down, "arrow.down.to.line")]\nbutton("bold")\nlet value = json["key"]';
    expect(names(source)).toEqual(["bold"]);
    expect(names(source, ["arrow.down.to.line", "key"])).toEqual(["arrow.down.to.line", "bold"]);
  });

  it("reports a symbol the map lacks with its place", () => {
    const uses = [{ file: "Picky/A.swift", line: 3 }];
    expect(compareWithMap({ symbols: { trash: uses, "new.symbol": uses }, assets: { "new-logo": [] } }, { symbols: { trash: {} }, assets: {} }).missing).toEqual([
      { kind: "symbol", name: "new.symbol", where: "Picky/A.swift:3" },
      { kind: "asset", name: "new-logo", where: "Picky/Assets.xcassets/new-logo.imageset" },
    ]);
  });
});

describe("drawing an icon", () => {
  it("uses the pixel grid of its size", () => {
    expect([10, 12, 13, 14, 16, 18, 20, 32].map((size) => icon("trash", { size }).props.viewBox)).toEqual(
      [12, 12, 12, 16, 16, 20, 20, 20].map((grid) => `0 0 ${grid} ${grid}`),
    );
    expect(icon("trash", { size: 13 }).props).toMatchObject({ width: 13, height: 13, fill: "currentColor" });
  });

  it("draws the variant asked for, and otherwise the symbol's own style", () => {
    expect(icon("folder", { variant: "filled" }).paths).toEqual(icon("folder.fill").paths);
    expect(icon("folder").paths).not.toEqual(icon("folder.fill").paths);
    expect(icon("checkmark", { variant: "filled" }).paths).not.toEqual(icon("checkmark").paths);
  });

  it("draws the same from an imported glyph as from the name", () => {
    expect(svgOf(Glyph({ glyph: trash, size: 16 })).paths).toEqual(icon("trash").paths);
  });

  it("is hidden from screen readers unless it has a label", () => {
    expect(icon("trash").props["aria-hidden"]).toBe("true");
    expect(icon("trash", { label: "Delete" }).props).toMatchObject({ role: "img", "aria-label": "Delete" });
    expect(icon("trash", { label: "Delete" }).props).not.toHaveProperty("aria-hidden");
  });

  it("tells names it can draw from names it cannot", () => {
    expect(isSymbolName("arrow.up.right")).toBe(true);
    expect(["arrow.up.wrong", "toString", ""].map(isSymbolName)).toEqual([false, false, false]);
  });
});

describe("asset catalog images", () => {
  const body = (vnode: VNode) => (svgOf(vnode).props.dangerouslySetInnerHTML as { __html: string }).__html;

  // parity: P26-035
  it("keeps the Hub marks' colors, tints the other glyphs, and leaves the Pickle's eyes open", () => {
    for (const name of ["PickyHubBrandLogo", "PickyHubSymbol"] as const) {
      expect(decodeURIComponent(String(svgOf(Mark({ name })).props.src))).toContain("#6699FF");
    }
    for (const name of ["PickyCursorNormal", "PickyCursorBlink", "PickyCursorHappy", "PickyCursorWink", "PickyCursorStartled", "PickleDockWait", "PickleDockBlocked", "PickleDockHelp"] as const) {
      const mark = Mark({ name });
      expect(svgOf(mark).props.fill).toBe("currentColor");
      expect(body(mark)).not.toMatch(/#[0-9a-f]{3}|class=|undefined/i);
    }
    const symbols = [IconSprite().props.children].flat() as VNode<{ id: string; children: VNode<Record<string, string>> }>[];
    expect(symbols.find((symbol) => symbol.props.id === "pickle-glyph")?.props.children.props["fill-rule"]).toBe("evenodd");
  });

  it("keeps the thick smile of a mascot whose style sheet shares rules between classes", () => {
    const smile = /<polyline[^>]*>/.exec(body(Mark({ name: "PickyCursorWink" })))?.[0] ?? "";
    for (const attribute of ['stroke-width="80"', 'stroke="currentColor"', 'fill="none"', 'stroke-linecap="round"']) expect(smile).toContain(attribute);
  });

  it("keeps the proportions of a wide mark", () => {
    expect(svgOf(Mark({ name: "github-logo", size: 14 })).props).toMatchObject({ width: 14, height: 14 });
    expect(svgOf(Mark({ name: "sentry-logo", size: 22 })).props).toMatchObject({ width: 25, height: 22 });
    expect(svgOf(Mark({ name: "PickyHubBrandLogo", size: 20 })).props).toMatchObject({ height: 20 });
  });
});
