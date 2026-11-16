import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatThemeApplied,
  formatThemeShown,
  formatThemeTokens,
  parseThemeText,
  registerUiThemeCommands,
  UiThemeCliInputError,
  type UiThemeSettingResult,
  type UiThemeToken,
} from "./ui-theme-cli.js";

const TOKENS: UiThemeToken[] = [
  { token: "surface1", group: "surface", kind: "background", summary: "Cards, panels, and the dock shell", light: "#FFFFFF", dark: "#171918", defaultLight: "#FFFFFF", defaultDark: "#171918", customized: false, carries: ["textPrimary"] },
  { token: "accent", group: "action", summary: "Primary action fill: buttons and switches", light: "#B45309", dark: "#B45309", defaultLight: "#2563EB", defaultDark: "#2563EB", customized: true },
  { token: "dockShellScrim", group: "surface", summary: "Near-solid layer over the dock material", light: "#FFFFFFF0", dark: "#171918F0", defaultLight: "#FFFFFFF0", defaultDark: "#171918F0", customized: false, kind: "background", follows: "surface1 at 94% opacity" },
];

const REPORT = {
  name: "Amber",
  customized: ["accent"],
  tokenCount: 69,
  lowContrast: [{ foreground: "textOnAccent", background: "accent", appearance: "dark", ratio: 2.41, recommended: 3 }],
  lookAlike: [{ first: "destructive", second: "warning", appearance: "dark" }],
  partlyChanged: [{ changed: ["accent"], unchanged: ["accentHover", "accentText", "accentSubtle"] }],
};

/** Runs one `picky ui-theme-*` command against an app that answers `answer`, and collects what the CLI did. */
async function runCli(args: string[], answer: UiThemeSettingResult, stdin = "") {
  const sent: unknown[] = [];
  const failures: { message: string; code: number }[] = [];
  const output: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  const program = new Command().exitOverride();
  registerUiThemeCommands(program, {
    setting: async (value) => {
      sent.push(value);
      return answer;
    },
    readStdin: async () => stdin,
    run: (action) => action(),
    fail: (message, code) => {
      failures.push({ message, code });
      throw new Error(message);
    },
  });
  try {
    await program.parseAsync(args, { from: "user" }).catch((error: Error) => {
      if (failures.length === 0) throw error;
    });
  } finally {
    write.mockRestore();
  }
  return { sent, failures, output: output.join("") };
}

describe("picky ui-theme-apply", () => {
  let folder: string | undefined;
  afterEach(async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
    folder = undefined;
  });

  it("sends the file's theme to the app and prints what changed, what is hard to read, and the undo", async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "picky-ui-theme-"));
    const file = path.join(folder, "amber.json");
    await writeFile(file, JSON.stringify({ name: "Amber", colors: { accent: "#B45309" } }));

    const { sent, output } = await runCli(["ui-theme-apply", file], { value: { name: "Amber" }, theme: REPORT });

    expect(sent).toEqual([{ name: "Amber", colors: { accent: "#B45309" } }]);
    expect(output).toBe([
      'Applied "Amber": 1 of 69 colors changed. Picky saved it and is redrawing its open windows; no restart needed.',
      "Hard to read (applied anyway):",
      "  textOnAccent on accent, dark: contrast 2.41 (recommended 3)",
      "Look alike: destructive and warning are nearly the same color in dark appearance, so a status is hard to tell from the other.",
      "Changed in part: accent changed while accentHover, accentText, accentSubtle keep Picky's colors.",
      "Undo: picky ui-theme-reset",
      "",
    ].join("\n"));
  });

  it("resolves image files beside the theme and keeps symbol sources intact", async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "picky-ui-theme-"));
    const file = path.join(folder, "cat.json");
    await writeFile(file, JSON.stringify({ images: {
      "cursor.normal": "./cat.svg", pickle: { file: "~/pickle.png", rendering: "original" },
      "logo.menuBar": { symbol: "pawprint.fill" },
    } }));
    const report = { ...REPORT, images: [
      { slot: "cursor.normal", kind: "file", rendering: "template" },
      { slot: "pickle", kind: "file", rendering: "original" },
      { slot: "logo.menuBar", kind: "symbol", rendering: "template" },
    ], imageCount: 12 };
    const { sent, output } = await runCli(["ui-theme-apply", file], { value: {}, theme: report });
    expect(sent).toEqual([{ images: {
      "cursor.normal": path.join(folder, "cat.svg"), pickle: { file: path.join(os.homedir(), "pickle.png"), rendering: "original" },
      "logo.menuBar": { symbol: "pawprint.fill" },
    } }]);
    expect(output).toContain('1 of 69 colors and 3 of 12 images changed.');
  });

  it("resolves standard-input image paths against the working directory", async () => {
    const { sent } = await runCli(["ui-theme-apply", "-"], { value: {}, theme: REPORT },
      JSON.stringify({ images: { pickle: { file: "./pickle.png" } } }));
    expect(sent).toEqual([{ images: { pickle: { file: path.resolve("pickle.png") } } }]);
  });

  it("reads the theme from standard input and answers in JSON for a script", async () => {
    const { sent, output } = await runCli(["ui-theme-apply", "-", "--json"], { value: { colors: {} }, theme: { ...REPORT, lowContrast: [], partlyChanged: [] } }, '{"colors": {}}');

    expect(sent).toEqual([{ colors: {} }]);
    expect(JSON.parse(output)).toMatchObject({ schemaVersion: 1, theme: { colors: {} }, report: { customized: ["accent"] } });
  });

  it("refuses a file that is not a JSON object before anything reaches the app", async () => {
    const { sent, failures } = await runCli(["ui-theme-apply", "-"], { value: null }, "[1, 2]");

    expect(sent).toEqual([]);
    expect(failures).toEqual([{ message: "Standard input must hold one JSON object with name and colors", code: 64 }]);
    expect(() => parseThemeText("{oops", "theme.json")).toThrow(UiThemeCliInputError);
  });
});

describe("picky ui-theme-reset and ui-theme-show", () => {
  it("asks the app for Picky's own look", async () => {
    const { sent, output } = await runCli(["ui-theme-reset"], { value: null });

    expect(sent).toEqual(["default"]);
    expect(output).toBe("Picky is back to its own look and is redrawing its open windows; no restart needed.\n");
  });

  it("says when no theme is applied and prints the theme when one is", () => {
    expect(formatThemeShown({ value: null })).toBe("Picky's own look (no theme).");
    expect(formatThemeShown({ value: { name: "Amber", colors: { accent: "#B45309" } }, theme: REPORT })).toBe(
      `Theme "Amber": 1 of 69 colors changed.\n${JSON.stringify({ name: "Amber", colors: { accent: "#B45309" } }, null, 2)}`,
    );
    expect(formatThemeApplied({ ...REPORT, name: null, lowContrast: [], lookAlike: [], partlyChanged: [] })).toBe(
      "Applied the theme: 1 of 69 colors changed. Picky saved it and is redrawing its open windows; no restart needed.\nUndo: picky ui-theme-reset",
    );
  });
});

describe("picky ui-theme-tokens", () => {
  it("lists each color with its values now, Picky's own values when a theme changed it, what it paints, and what it follows", () => {
    expect(formatThemeTokens(TOKENS)).toBe([
      "surface1        #FFFFFF / #171918  surface, background: Cards, panels, and the dock shell",
      // An app that does not say what a color paints still gets its line.
      "accent          #B45309 / #B45309 (Picky: #2563EB / #2563EB)  action: Primary action fill: buttons and switches",
      "dockShellScrim  #FFFFFFF0 / #171918F0  surface, background: Near-solid layer over the dock material. Follows surface1 at 94% opacity unless set.",
    ].join("\n"));
  });

  it("narrows to one group and refuses a group the app does not have", async () => {
    const { output } = await runCli(["ui-theme-tokens", "--group", "action"], { value: null, tokens: TOKENS });
    expect(output).toBe("accent  #B45309 / #B45309 (Picky: #2563EB / #2563EB)  action: Primary action fill: buttons and switches\n");

    const { failures } = await runCli(["ui-theme-tokens", "--group", "fonts"], { value: null, tokens: TOKENS });
    expect(failures).toEqual([{ message: 'Unknown group "fonts". Groups: surface, action', code: 64 }]);
  });
});


describe("image slot discovery", () => {
  const imageSlots = [
    { key: "cursor.normal", summary: "The pointer mascot.", customized: true, fallback: null },
    { key: "cursor.blink", summary: "Blinking mascot.", customized: false, fallback: "cursor.normal" },
  ];
  const answer = { value: null, tokens: TOKENS, imageSlots };

  it("prints slots after colors, marks the ones the theme sets, and includes their fallback in JSON", async () => {
    const text = await runCli(["ui-theme-tokens"], answer);
    expect(text.output.trimEnd().split("\n").slice(-2)).toEqual([
      "cursor.normal  image (set by the theme): The pointer mascot.",
      "cursor.blink   image: Blinking mascot. Falls back to cursor.normal.",
    ]);
    const json = await runCli(["ui-theme-tokens", "--json"], answer);
    expect(JSON.parse(json.output).imageSlots).toEqual(imageSlots);
  });

  it("lists only the image slots for --group images and leaves them out of a color group", async () => {
    const images = await runCli(["ui-theme-tokens", "--group", "images"], answer);
    expect(images.output).toBe("cursor.normal  image (set by the theme): The pointer mascot.\ncursor.blink   image: Blinking mascot. Falls back to cursor.normal.\n");
    const colors = await runCli(["ui-theme-tokens", "--group", "action", "--json"], answer);
    expect(JSON.parse(colors.output)).toMatchObject({ tokens: [{ token: "accent" }], imageSlots: [] });
  });
});
