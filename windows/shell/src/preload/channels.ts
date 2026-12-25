/** What the preload scripts and the shell's own process say to each other, and what a page may make them say. */
import type { HitShapes, HubOpening, HubWindowState } from "../../../../web/desktop/src/page/shell";
import type { Point } from "../geometry";

/** Page to shell. */
export interface FromPage {
  "hud:shapes": HitShapes;
  "hud:shown": { card: string | null; isMinimized: boolean };
  "hud:keyboard": boolean;
  "hub:close": null;
  "hub:quit": string;
  /** The page listens for `hub:open` from now on. */
  "hub:listening": null;
  "page:external": string;
  /** What the page had not stored yet is stored: the answer to `page:leave`. */
  "page:left": null;
  /** The page's local storage, whole. */
  "page:storage": Record<string, string>;
}

/** Shell to page. */
export interface ToPage {
  "hud:pointer": Point | null;
  "hub:state": HubWindowState;
  "hub:open": HubOpening;
  /** Picky ends, and the window goes once the page answered. */
  "page:leave": null;
}

/** Asked synchronously while the page's document starts. */
export const READ_STORAGE = "page:readStorage";

const MAX_SHAPES = 64;
const MAX_COORDINATE = 100_000;
const MAX_STORAGE_CHARS = 1_000_000;
const QUIT_CHOICES = ["quit", "restart", "quitKeepingBackground", "quitStoppingBackground"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown, least = -MAX_COORDINATE): value is number => typeof value === "number" && value >= least && value <= MAX_COORDINATE;
const isText = (value: unknown, most: number): value is string => typeof value === "string" && value.length <= most;
const isNothing = (value: unknown): boolean => value === null;

/** Checked in the preload script and again in the shell: a page that was taken over speaks to the second one directly at best. */
export const VALID: { [Channel in keyof FromPage]: (value: unknown) => boolean } = {
  "hud:shapes": (value) => isRecord(value) && Number.isSafeInteger(value.revision) && Array.isArray(value.rects) && value.rects.length <= MAX_SHAPES
    && value.rects.every((rect) => isRecord(rect) && isNumber(rect.x) && isNumber(rect.y) && isNumber(rect.width, 0) && isNumber(rect.height, 0) && isNumber(rect.radius, 0)),
  "hud:shown": (value) => isRecord(value) && (value.card === null || isText(value.card, 200)) && typeof value.isMinimized === "boolean",
  "hud:keyboard": (value) => typeof value === "boolean",
  "hub:close": isNothing,
  "hub:quit": (value) => typeof value === "string" && QUIT_CHOICES.includes(value),
  "hub:listening": isNothing,
  "page:external": (value) => isText(value, 8_192),
  "page:left": isNothing,
  "page:storage": (value) => isRecord(value) && Object.values(value).every((text) => typeof text === "string") && JSON.stringify(value).length <= MAX_STORAGE_CHARS,
};

/** `--picky-<name>=<value>` in a window's `additionalArguments`. */
export function argument(args: readonly string[], name: string): string | undefined {
  const start = `--picky-${name}=`;
  const found = args.find((entry) => entry.startsWith(start));
  return found === undefined ? undefined : decodeURIComponent(found.slice(start.length));
}
export const asArgument = (name: string, value: string): string => `--picky-${name}=${encodeURIComponent(value)}`;
