import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { Command } from "commander";
import { nativePathArgument, resolvePathArgument } from "../platform/path-argument.js";

/** `picky ui-theme-*`: the input mistakes the CLI reports with exit code 64 before anything is sent. */
export class UiThemeCliInputError extends Error {}

/**
 * The app setting a theme travels through. The Mac app checks the theme, saves it, repaints its open windows, and answers
 * with what changed (`Picky/Theme/PickyThemeSettings.swift`); nothing here knows the color names.
 */
export const UI_THEME_SETTING_KEY = "ui.theme";

export interface UiThemeToken {
  token: string;
  group: string;
  summary: string;
  light: string;
  dark: string;
  defaultLight: string;
  defaultDark: string;
  customized: boolean;
  /** What the color paints: background (words are read on it), text, border, or fill. */
  kind?: string;
  /** The color it draws while the theme does not set it, in words: "surface2 at 55% opacity". */
  follows?: string;
  /** For a text: the backgrounds it has to stay readable on. */
  readOn?: string[];
  /** For a background: the texts that have to stay readable on it. */
  carries?: string[];
}

interface UiThemeContrastFinding {
  foreground: string;
  background: string;
  appearance: string;
  ratio: number;
  recommended: number;
}

export interface UiThemeImageSlot {
  key: string;
  summary: string;
  customized: boolean;
  fallback: string | null;
}

export interface UiThemeReport {
  name: string | null;
  customized: string[];
  tokenCount: number;
  imageCount?: number;
  images?: { slot: string; kind: string; rendering: string }[];
  lowContrast: UiThemeContrastFinding[];
  lookAlike?: { first: string; second: string; appearance: string }[];
  partlyChanged: { changed: string[]; unchanged: string[] }[];
}

/** The app's answer to reading or setting `ui.theme`. */
export interface UiThemeSettingResult {
  value: unknown;
  theme?: UiThemeReport;
  tokens?: UiThemeToken[];
  imageSlots?: UiThemeImageSlot[];
}

/** Reads a theme file's text. The app decides whether it is a valid theme; this only refuses what is not a JSON object. */
export function parseThemeText(text: string, source: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UiThemeCliInputError(`${source} is not JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UiThemeCliInputError(`${source} must hold one JSON object with name and colors`);
  }
  return parsed as Record<string, unknown>;
}

/** Resolve image paths beside the theme, not beside the CLI executable or the Mac app. */
export function resolveThemeImages(theme: Record<string, unknown>, folder: string): Record<string, unknown> {
  const images = theme.images;
  if (!images || typeof images !== "object" || Array.isArray(images)) return theme;
  const absolute = (path: string): string => {
    if (path === "~") return homedir();
    if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
    return path ? resolvePathArgument(folder, path) : path;
  };
  return {
    ...theme,
    images: Object.fromEntries(Object.entries(images).map(([key, source]) => {
      if (typeof source === "string") return [key, absolute(source)];
      if (source && typeof source === "object" && !Array.isArray(source) && "file" in source && typeof source.file === "string") {
        return [key, { ...source, file: absolute(source.file) }];
      }
      return [key, source];
    })),
  };
}

function themeLabel(report: UiThemeReport): string {
  return report.name ? `"${report.name}"` : "the theme";
}

/**
 * What an agent or a person reads after a theme was applied: what changed, what is hard to read, and how to undo it.
 * The first line says what the app did (checked, saved, and started redrawing). Nobody looked at a frame, so it does not
 * say the windows are repainted.
 */
export function formatThemeApplied(report: UiThemeReport): string {
  const images = report.images?.length ? ` and ${report.images.length} of ${report.imageCount ?? 12} images` : "";
  const lines = [
    `Applied ${themeLabel(report)}: ${report.customized.length} of ${report.tokenCount} colors${images} changed. Picky saved it and is redrawing its open windows; no restart needed.`,
  ];
  if (report.lowContrast.length > 0) {
    lines.push("Hard to read (applied anyway):");
    for (const finding of report.lowContrast) {
      lines.push(`  ${finding.foreground} on ${finding.background}, ${finding.appearance}: contrast ${finding.ratio} (recommended ${finding.recommended})`);
    }
  }
  for (const pair of report.lookAlike ?? []) {
    lines.push(`Look alike: ${pair.first} and ${pair.second} are nearly the same color in ${pair.appearance} appearance, so a status is hard to tell from the other.`);
  }
  for (const family of report.partlyChanged) {
    lines.push(`Changed in part: ${family.changed.join(", ")} changed while ${family.unchanged.join(", ")} keep Picky's colors.`);
  }
  lines.push("Undo: picky ui-theme-reset");
  return lines.join("\n");
}

export function formatThemeShown(result: UiThemeSettingResult): string {
  if (result.value === null || result.value === undefined) return "Picky's own look (no theme).";
  const report = result.theme;
  const head = report
    ? `Theme ${themeLabel(report)}: ${report.customized.length} of ${report.tokenCount} colors changed.`
    : "A theme is applied.";
  return `${head}\n${JSON.stringify(result.value, null, 2)}`;
}

/** The group name that lists the image slots instead of a group of colors. */
export const UI_THEME_IMAGES_GROUP = "images";

/**
 * One line per color (name, light and dark value now, Picky's own values when the theme changed it, its group and what
 * it paints, where it shows, and the color it follows while unset), then one line per image slot. `group` narrows to one
 * group of colors, or to the image slots with `images`. The pairs that have to stay readable are in the JSON only.
 */
export function formatThemeTokens(tokens: UiThemeToken[], group?: string, imageSlots: UiThemeImageSlot[] = []): string {
  const groups = [...new Set(tokens.map((token) => token.group)), ...(imageSlots.length > 0 ? [UI_THEME_IMAGES_GROUP] : [])];
  if (group !== undefined && !groups.includes(group)) {
    throw new UiThemeCliInputError(`Unknown group "${group}". Groups: ${groups.join(", ")}`);
  }
  const shown = group === undefined ? tokens : tokens.filter((token) => token.group === group);
  const width = Math.max(0, ...shown.map((token) => token.token.length));
  const colorLines = shown.map((token) => {
    const own = token.customized ? ` (Picky: ${token.defaultLight} / ${token.defaultDark})` : "";
    const kind = token.kind ? `, ${token.kind}` : "";
    const follows = token.follows ? `. Follows ${token.follows} unless set.` : "";
    return `${token.token.padEnd(width)}  ${token.light} / ${token.dark}${own}  ${token.group}${kind}: ${token.summary}${follows}`;
  });
  const slots = group === undefined || group === UI_THEME_IMAGES_GROUP ? imageSlots : [];
  const slotWidth = Math.max(0, ...slots.map((slot) => slot.key.length));
  const slotLines = slots.map((slot) => {
    const state = slot.customized ? " (set by the theme)" : "";
    const fallback = slot.fallback ? ` Falls back to ${slot.fallback}.` : "";
    return `${slot.key.padEnd(slotWidth)}  image${state}: ${slot.summary}${fallback}`;
  });
  return [...colorLines, ...slotLines].join("\n");
}

export interface UiThemeCliDeps {
  /** Reads `ui.theme` (value undefined) or sets it, and resolves with the app's answer. */
  setting(value?: unknown): Promise<UiThemeSettingResult>;
  readStdin(): Promise<string>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

/**
 * `picky ui-theme-*`: recolor Picky's windows while it runs. The commands are a readable front of the `ui.theme` app setting,
 * so `picky settings-get ui.theme` and `picky settings-set ui.theme default` reach the same place.
 */
export function registerUiThemeCommands(program: Command, deps: UiThemeCliDeps): void {
  const input = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error instanceof UiThemeCliInputError) deps.fail(error.message, 64);
      throw error;
    }
  };
  const print = (json: boolean | undefined, value: object, text: string): void => {
    process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n` : `${text}\n`);
  };

  program
    .command("ui-theme-show")
    .description("Print the theme Picky draws with, or say that it draws its own look.")
    .option("--json", "Emit { schemaVersion: 1, theme, report } to stdout")
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const result = await deps.setting();
        print(options.json, { theme: result.value ?? null, report: result.theme ?? null }, formatThemeShown(result));
      });
    });

  program
    .command("ui-theme-tokens")
    .description("List every color and image slot a theme can change, with where it shows.")
    .option("--group <group>", "Only one group, such as surface, text, hub, or images. An unknown name is an error that lists the groups")
    .option("--json", "Emit { schemaVersion: 1, tokens, imageSlots } to stdout")
    .action(async (options: { group?: string; json?: boolean }) => {
      await deps.run(async () => {
        const result = await deps.setting();
        const tokens = result.tokens ?? [];
        const imageSlots = result.imageSlots ?? [];
        const text = input(() => formatThemeTokens(tokens, options.group, imageSlots));
        print(options.json, {
          tokens: options.group ? tokens.filter((token) => token.group === options.group) : tokens,
          imageSlots: options.group === undefined || options.group === UI_THEME_IMAGES_GROUP ? imageSlots : [],
        }, text);
      });
    });

  program
    .command("ui-theme-apply <file>")
    .description("Apply a theme file: Picky checks it, saves it, and redraws its open windows without a restart. Pass - to read the theme from standard input.")
    .option("--json", "Emit { schemaVersion: 1, theme, report } to stdout")
    .addHelpText("after", `
A theme is a JSON object. Colors it leaves out keep Picky's own values:

  {
    "name": "Paper",
    "colors": {
      "accent": "#B45309",
      "surface1": { "light": "#FDF6E3", "dark": "#1F1B16" }
    }
  }

Images may be file paths or { "file": "./cat.svg", "rendering": "original" } or { "symbol": "pawprint.fill" }.
Relative image paths are resolved beside the theme file (standard input uses the working directory).
The default rendering is template: Picky tints the image. Original keeps its colors.
logo.menuBar always uses template rendering.
A file is a PNG, JPEG, HEIC, TIFF, GIF, or SVG of at most 4 MB and 4096 pixels on a side. Picky keeps
its own small copy. An SVG may only use its own elements: no scripts, and no href or url() other than "#id".

A color is "#RRGGBB" or "#RRGGBBAA", for both appearances or one value each for light and dark.
picky ui-theme-tokens lists the names. A theme with an unknown name, a malformed color, an image
that cannot be read, or text that cannot be read on its surface is refused as a whole, and the
message names every problem.

Examples:
  $ picky ui-theme-apply ./paper.json
  $ picky ui-theme-apply - <<'EOF'
  {"name": "Amber buttons", "colors": {"accent": "#B45309", "accentHover": "#92400E"}}
  EOF
`)
    .action(async (file: string, options: { json?: boolean }) => {
      await deps.run(async () => {
        const text = file === "-" ? await deps.readStdin() : await readFile(nativePathArgument(file), "utf8").catch((error: Error) => deps.fail(`Cannot read ${file}: ${error.message}`, 64));
        const theme = resolveThemeImages(input(() => parseThemeText(text, file === "-" ? "Standard input" : file)), file === "-" ? process.cwd() : dirname(resolvePathArgument(process.cwd(), file)));
        const result = await deps.setting(theme);
        if (!result.theme) deps.fail("This Picky build does not report themes. Update Picky and try again.", 1);
        print(options.json, { theme: result.value ?? null, report: result.theme }, formatThemeApplied(result.theme));
      });
    });

  program
    .command("ui-theme-reset")
    .description("Return to Picky's own look. Open windows are redrawn without a restart.")
    .option("--json", "Emit { schemaVersion: 1, theme, report } to stdout")
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const result = await deps.setting("default");
        print(options.json, { theme: null, report: result.theme ?? null }, "Picky is back to its own look and is redrawing its open windows; no restart needed.");
      });
    });
}
