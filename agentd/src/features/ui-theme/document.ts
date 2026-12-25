/**
 * Reads a theme someone asks Picky to apply (`PickyThemeDocument.parse`). Nothing is skipped: an unknown color name or a malformed value
 * refuses the whole document, because a theme that silently drops what it could not read looks applied while it is not. A stored theme
 * is read leniently instead (`readTheme` in ../app-settings/shapes.ts).
 */
import type { ThemeDocument } from "../app-settings/shapes.js";
import { parseColor } from "./color.js";
import { THEME_IMAGE_SLOTS, THEME_TOKENS } from "./token-table.generated.js";
import { TOKEN_BY_KEY } from "./token-table.js";

export type ThemeImageSource = ThemeDocument["images"][string];

export interface ThemeIssue {
  /** Where in the document, such as `colors.surface1.dark`. */
  path: string;
  message: string;
}

/** Why a theme was not applied, one issue per line, so an agent can fix them all in one pass. */
export class ThemeRefusal extends Error {
  constructor(readonly issues: readonly ThemeIssue[]) {
    super(issues.map(({ path, message }) => `${path}: ${message}`).join("\n"));
    this.name = "ThemeRefusal";
  }
}

const SCHEMA_VERSION = 1;
const MAX_NAME_LENGTH = 80;
const COLOR_FORMAT = "Use #RRGGBB or #RRGGBBAA.";
/** The first number a Swift `Int` does not hold. */
const INT_LIMIT = 2 ** 63;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const characters = (text: string): string[] => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].map(({ segment }) => segment);

export function parseTheme(json: unknown): ThemeDocument {
  if (!isFields(json)) throw new ThemeRefusal([{ path: "theme", message: "A theme is a JSON object with name and colors." }]);
  const issues: ThemeIssue[] = [];
  const refuse = (path: string, message: string): void => void issues.push({ path, message });

  for (const key of Object.keys(json).sort()) {
    if (!["schemaVersion", "name", "colors", "images"].includes(key)) refuse(key, "Unknown field. A theme has name, colors, images, and schemaVersion.");
  }
  checkVersion(json.schemaVersion, refuse);
  const name = readName(json.name, refuse);
  const theme: ThemeDocument = { schemaVersion: SCHEMA_VERSION, ...(name === undefined ? {} : { name }), colors: readColors(json.colors, refuse), images: readImages(json.images, refuse) };
  if (issues.length > 0) throw new ThemeRefusal(issues);
  return theme;
}

type Refuse = (path: string, message: string) => void;

function checkVersion(version: unknown, refuse: Refuse): void {
  if (version === undefined) return;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version >= INT_LIMIT) refuse("schemaVersion", `Use the number ${SCHEMA_VERSION}.`);
  else if (version > SCHEMA_VERSION) refuse("schemaVersion", `This theme is for a newer Picky (schema ${BigInt(version)}). This Picky reads schema ${SCHEMA_VERSION}.`);
}

function readName(name: unknown, refuse: Refuse): string | undefined {
  if (name === undefined || name === null) return undefined;
  if (typeof name === "string" && name.trim() !== "" && characters(name).length <= MAX_NAME_LENGTH) return name.trim();
  refuse("name", `Use a name of 1 to ${MAX_NAME_LENGTH} characters.`);
  return undefined;
}

function readColors(colors: unknown, refuse: Refuse): ThemeDocument["colors"] {
  const read: ThemeDocument["colors"] = {};
  if (colors === undefined) return read;
  if (!isFields(colors)) {
    refuse("colors", "Use an object of color name to color.");
    return read;
  }
  for (const key of Object.keys(colors).sort()) {
    if (!TOKEN_BY_KEY.has(key)) {
      refuse(`colors.${key}`, unknownColor(key));
      continue;
    }
    const color = parseEntry(colors[key], `colors.${key}`, refuse);
    if (color !== undefined) read[key] = color;
  }
  return read;
}

function readImages(images: unknown, refuse: Refuse): ThemeDocument["images"] {
  const read: ThemeDocument["images"] = {};
  if (images === undefined) return read;
  if (!isFields(images)) {
    refuse("images", "Use an object of image slot to file or symbol.");
    return read;
  }
  for (const key of Object.keys(images).sort()) {
    if (!THEME_IMAGE_SLOTS.some((slot) => slot.key === key)) {
      refuse(`images.${key}`, unknownSlot(key));
      continue;
    }
    const image = parseImage(images[key], `images.${key}`, refuse);
    if (image) read[key] = image;
    if (key === "logo.menuBar" && image?.rendering === "original") refuse(`images.${key}.rendering`, "The menu bar icon is always drawn as a template.");
  }
  return read;
}

function parseEntry(value: unknown, path: string, refuse: Refuse): ThemeDocument["colors"][string] | undefined {
  if (typeof value === "string") {
    if (parseColor(value)) return value;
    refuse(path, `"${value}" is not a color. ${COLOR_FORMAT}`);
    return undefined;
  }
  if (!isFields(value)) {
    refuse(path, `Use a color string, or an object with light and dark. ${COLOR_FORMAT}`);
    return undefined;
  }
  let isValid = true;
  for (const key of Object.keys(value).sort()) {
    if (key === "light" || key === "dark") continue;
    refuse(`${path}.${key}`, "Unknown appearance. Use light and dark.");
    isValid = false;
  }
  const pair: { light?: string; dark?: string } = {};
  for (const appearance of ["light", "dark"] as const) {
    if (!Object.hasOwn(value, appearance)) continue;
    const color = value[appearance];
    if (typeof color === "string" && parseColor(color)) pair[appearance] = color;
    else {
      refuse(`${path}.${appearance}`, `Not a color. ${COLOR_FORMAT}`);
      isValid = false;
    }
  }
  if (isValid && pair.light === undefined && pair.dark === undefined) {
    refuse(path, "Give light, dark, or both.");
    isValid = false;
  }
  return isValid ? pair : undefined;
}

function parseImage(value: unknown, path: string, refuse: Refuse): ThemeImageSource | undefined {
  if (typeof value === "string" && value !== "") return { file: value, rendering: "template" };
  if (!isFields(value)) {
    refuse(path, "Use a file path, or an object with file or symbol.");
    return undefined;
  }
  let isValid = true;
  const reject: Refuse = (at, message) => {
    isValid = false;
    refuse(at, message);
  };
  for (const key of Object.keys(value).sort()) {
    if (!["file", "symbol", "rendering"].includes(key)) reject(`${path}.${key}`, "Unknown image field. Use file, symbol, and rendering.");
  }
  const image: ThemeImageSource = { rendering: "template" };
  for (const key of ["file", "symbol"] as const) {
    if (!Object.hasOwn(value, key)) continue;
    const text = value[key];
    if (typeof text === "string" && text !== "") image[key] = text;
    else reject(`${path}.${key}`, "Use a non-empty string.");
  }
  if (Object.hasOwn(value, "file") === Object.hasOwn(value, "symbol")) reject(path, "Use exactly one of file or symbol.");
  if (Object.hasOwn(value, "rendering")) {
    if (value.rendering === "template" || value.rendering === "original") image.rendering = value.rendering;
    else reject(`${path}.rendering`, "Use template or original.");
  }
  return isValid ? image : undefined;
}

function unknownColor(key: string): string {
  const near = nearest(key, THEME_TOKENS);
  return near === undefined ? "Unknown color. `picky ui-theme-tokens` lists the names." : `Unknown color. Did you mean ${near}?`;
}

function unknownSlot(key: string): string {
  const near = nearest(key, THEME_IMAGE_SLOTS);
  return `Unknown image slot.${near === undefined ? " picky ui-theme-tokens lists the image slots." : ` Did you mean ${near}?`}`;
}

/** The first of the nearest names, when it is near enough to be what was meant. */
function nearest(key: string, names: readonly { key: string }[]): string | undefined {
  const wanted = characters(key.toLowerCase());
  let best: { key: string; distance: number } | undefined;
  for (const { key: name } of names) {
    const distance = editDistance(wanted, characters(name.toLowerCase()));
    if (!best || distance < best.distance) best = { key: name, distance };
  }
  return best && best.distance <= Math.max(2, Math.floor(characters(key).length / 3)) ? best.key : undefined;
}

function editDistance(a: readonly string[], b: readonly string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (const [i, left] of a.entries()) {
    const current = [i + 1];
    for (const [j, right] of b.entries()) current.push(Math.min(previous[j + 1]! + 1, current[j]! + 1, previous[j]! + (left === right ? 0 : 1)));
    previous = current;
  }
  return previous[b.length]!;
}
