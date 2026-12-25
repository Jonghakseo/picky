/** The color of every token under a theme, and what Picky checks before it draws with them (`PickyThemePalette.swift`). */
import type { ThemeDocument } from "../app-settings/shapes.js";
import { colorDistance, composited, contrastRatio, parseColor, sameColor, type Rgba } from "./color.js";
import { parseTheme, ThemeRefusal, type ThemeImageSource } from "./document.js";
import { THEME_FAMILIES, THEME_PLACES, THEME_TOKENS } from "./token-table.generated.js";
import { backgroundsIn, READING_PAIRS, TOKEN_BY_KEY, type ThemeTextLevel } from "./token-table.js";

export const APPEARANCES = ["light", "dark"] as const;
export type ThemeAppearance = (typeof APPEARANCES)[number];

export class ThemePalette {
  private readonly colors = { light: new Map<string, Rgba>(), dark: new Map<string, Rgba>() };
  private readonly set = { light: new Set<string>(), dark: new Set<string>() };

  /** `null` is Picky's own look. Names this version does not know and values that are no colors are skipped. */
  constructor(document: ThemeDocument | null) {
    for (const [key, entry] of Object.entries(document?.colors ?? {})) {
      if (!TOKEN_BY_KEY.has(key)) continue;
      for (const appearance of APPEARANCES) {
        const text = typeof entry === "string" ? entry : entry[appearance];
        const color = text === undefined ? undefined : parseColor(text);
        if (!color) continue;
        this.colors[appearance].set(key, color);
        this.set[appearance].add(key);
      }
    }
  }

  color(key: string, appearance: ThemeAppearance): Rgba {
    const known = this.colors[appearance].get(key);
    if (known) return known;
    const resting = TOKEN_BY_KEY.get(key)![appearance];
    const base = "follows" in resting ? this.color(resting.follows, appearance) : parseColor(resting.color)!;
    const color = { ...base, alpha: base.alpha * resting.alpha };
    this.colors[appearance].set(key, color);
    return color;
  }

  /** Whether the theme sets it in that appearance; a token that only follows another one is not set. */
  isCustomized(key: string, appearance: ThemeAppearance): boolean {
    return this.set[appearance].has(key);
  }

  /** Whether the theme draws it differently from Picky's own look, also because it sets the color this one follows. */
  changes(key: string, appearance: ThemeAppearance): boolean {
    return !sameColor(this.color(key, appearance), STANDARD_PALETTE.color(key, appearance));
  }

  get customized(): string[] {
    return THEME_TOKENS.map(({ key }) => key).filter((key) => APPEARANCES.some((appearance) => this.isCustomized(key, appearance)));
  }

  /** The token whose value decides this one's color: itself, or the one it follows, through every link. */
  source(key: string, appearance: ThemeAppearance): string {
    let current = key;
    while (!this.isCustomized(current, appearance)) {
      const resting = TOKEN_BY_KEY.get(current)![appearance];
      if (!("follows" in resting)) break;
      current = resting.follows;
    }
    return current;
  }
}

export const STANDARD_PALETTE = new ThemePalette(null);

export interface ContrastFinding {
  foreground: string;
  background: string;
  appearance: ThemeAppearance;
  ratio: number;
  minimum: number;
  message: string;
}

export interface AppearanceMismatch {
  /** The token that decides the background's color. */
  source: string;
  appearance: ThemeAppearance;
  message: string;
}

export interface ThemeReport {
  name?: string;
  images: Readonly<Record<string, ThemeImageSource>>;
  customized: readonly string[];
  /** Text that cannot be read. A theme with any of these is refused. */
  unreadable: readonly ContrastFinding[];
  /** Backgrounds the system's own text cannot be read on. A theme with any of these is refused. */
  mismatches: readonly AppearanceMismatch[];
  /** Under the recommended contrast: applied and said. */
  lowContrast: readonly ContrastFinding[];
  lookAlikes: readonly { first: string; second: string; appearance: ThemeAppearance }[];
  partialFamilies: readonly { changed: string[]; unchanged: string[] }[];
}

/** Under `floor` a text cannot be read; under `recommended` it is hard to. */
const LEVELS: Readonly<Record<ThemeTextLevel, { floor: number; recommended: number }>> = { body: { floor: 3, recommended: 4.5 }, quiet: { floor: 2, recommended: 3 } };

/** Colors that say what happened. Two of them looking alike hides which one it was. */
const STATUS_GROUPS = [
  ["destructive", "warning", "success", "info"],
  ["destructiveText", "warningText", "successText"],
  ["status.running", "status.waiting", "status.blocked", "status.completed", "status.failed"],
] as const;
const LOOK_ALIKE_DISTANCE = 48;

/** What may lie under the lowest surface: any brightness. Under a see-through one the worst backdrop is the one as bright as the text. */
const BACKDROPS: readonly Rgba[] = Array.from({ length: 33 }, (_, step) => ({ red: step / 32, green: step / 32, blue: step / 32, alpha: 1 }));

/** Text the system colors itself: dark in light appearance, light in dark. */
const SYSTEM_TEXT: Readonly<Record<ThemeAppearance, Rgba>> = { light: { red: 0, green: 0, blue: 0, alpha: 0.85 }, dark: { red: 1, green: 1, blue: 1, alpha: 0.85 } };

/** As it is seen, at its worst: each translucent color is first laid over what is under it. */
function contrastOf(text: Rgba, stack: readonly string[], palette: ThemePalette, appearance: ThemeAppearance): number {
  const layers = stack.map((key) => palette.color(key, appearance)).reverse();
  return Math.min(...BACKDROPS.map((backdrop) => {
    const surface = layers.reduce((under, layer) => composited(layer, under), backdrop);
    return contrastRatio(composited(text, surface), surface);
  }));
}

const following = (key: string, source: string): string => (key === source ? key : `${key} (follows ${source})`);

/** Only colors the theme changes are judged: Picky's own values are not its author's to fix. */
export function themeReport(document: ThemeDocument | null, palette: ThemePalette): ThemeReport {
  const isChanged = (keys: readonly string[], appearance: ThemeAppearance): boolean => keys.some((key) => palette.changes(key, appearance));
  const customized = palette.customized;
  return {
    ...(document?.name === undefined ? {} : { name: document.name }),
    images: document?.images ?? {},
    customized,
    ...readability(palette, isChanged),
    mismatches: appearanceMismatches(palette, isChanged),
    lookAlikes: STATUS_GROUPS.flatMap((group) => group.flatMap((first, index) => group.slice(index + 1).flatMap((second) => APPEARANCES
      .filter((appearance) => isChanged([first, second], appearance) && colorDistance(palette.color(first, appearance), palette.color(second, appearance)) < LOOK_ALIKE_DISTANCE)
      .map((appearance) => ({ first, second, appearance }))))),
    partialFamilies: THEME_FAMILIES.map((family) => ({ changed: family.filter((key) => customized.includes(key)), unchanged: family.filter((key) => !customized.includes(key)) }))
      .filter(({ changed, unchanged }) => changed.length > 0 && unchanged.length > 0),
  };
}

type IsChanged = (keys: readonly string[], appearance: ThemeAppearance) => boolean;

/**
 * Every text against every background of the places they share. A token that follows another repeats its trouble on every pair it takes
 * part in, so each pair of deciding tokens is said once; a pair that is worse than what was said about its cause is still said.
 */
function readability(palette: ThemePalette, isChanged: IsChanged): Pick<ThemeReport, "unreadable" | "lowContrast"> {
  const unreadable: ContrastFinding[] = [];
  const lowContrast: ContrastFinding[] = [];
  const saidUnreadable = new Set<string>();
  const said = new Set<string>();
  for (const { text, backgrounds, level } of READING_PAIRS) {
    const background = backgrounds[0]!;
    const { floor, recommended } = LEVELS[level];
    for (const appearance of APPEARANCES) {
      if (!isChanged([text, ...backgrounds], appearance)) continue;
      const ratio = contrastOf(palette.color(text, appearance), backgrounds, palette, appearance);
      if (ratio >= recommended) continue;
      const [textSource, backgroundSource] = [palette.source(text, appearance), palette.source(background, appearance)];
      const cause = `${textSource} ${backgroundSource} ${appearance}`;
      const isUnreadable = ratio < floor;
      if ((isUnreadable ? saidUnreadable : said).has(cause)) continue;
      if (isUnreadable) saidUnreadable.add(cause);
      said.add(cause);
      const minimum = isUnreadable ? floor : recommended;
      (isUnreadable ? unreadable : lowContrast).push({
        foreground: text, background, appearance, ratio, minimum,
        message: `${following(text, textSource)} on ${following(background, backgroundSource)} has a contrast of ${ratio.toFixed(2)} in ${appearance} appearance; it needs ${minimum.toFixed(1)}.`,
      });
    }
  }
  return { unreadable, lowContrast };
}

function appearanceMismatches(palette: ThemePalette, isChanged: IsChanged): AppearanceMismatch[] {
  const found: AppearanceMismatch[] = [];
  const said = new Set<string>();
  for (const { place, carriesSystemText } of THEME_PLACES) {
    if (!carriesSystemText) continue;
    for (const stack of backgroundsIn(place)) {
      for (const appearance of APPEARANCES) {
        if (!isChanged(stack, appearance)) continue;
        const ratio = contrastOf(SYSTEM_TEXT[appearance], stack, palette, appearance);
        if (ratio >= LEVELS.body.floor) continue;
        // A thin tint is as dark as what it lies on: name the layer that decides the brightness.
        const deciding = stack.find((key) => palette.color(key, appearance).alpha >= 0.5) ?? stack.at(-1)!;
        const source = palette.source(deciding, appearance);
        if (said.has(`${source} ${appearance}`)) continue;
        said.add(`${source} ${appearance}`);
        const isDark = appearance === "dark";
        const [fault, tone, keep, other] = isDark ? ["too bright", "light", "dark", "light"] : ["too dark", "dark", "light", "dark"];
        found.push({
          source, appearance,
          message: `${following(deciding, source)} is ${fault} for ${appearance} appearance: text the system colors itself (native controls, hints in text fields, some labels) stays ${tone} there and has a contrast of ${ratio.toFixed(2)} on it; it needs ${LEVELS.body.floor.toFixed(1)}. Keep the ${appearance} value ${keep} and put ${other} colors in the ${other} value.`,
        });
      }
    }
  }
  return found;
}

/** The checks a theme passes before Picky draws with it. Throws `ThemeRefusal` with every issue otherwise. */
export function validateTheme(json: unknown): ThemeDocument {
  const document = parseTheme(json);
  const report = themeReport(document, new ThemePalette(document));
  // The appearance first: a background on the wrong end of the scale is usually why the text on it fails too.
  const issues = [
    ...report.mismatches.map(({ source, appearance, message }) => ({ path: `colors.${source}.${appearance}`, message })),
    ...report.unreadable.map(({ foreground, message }) => ({ path: `colors.${foreground}`, message })),
  ];
  if (issues.length > 0) throw new ThemeRefusal(issues);
  return document;
}
