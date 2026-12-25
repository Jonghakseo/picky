/** What the generated table of colors is made of, and the orders and pairs that follow from it (`PickyColorToken.swift`). */
import { THEME_PLACES, THEME_TOKENS } from "./token-table.generated.js";

export type ThemePlace = "hud" | "code" | "codeEmphasis" | "accentFill" | "notificationChip" | "composer" | "userBubble" | "codeBlock" | "hub" | "hubActionFill";
export type ThemeTextLevel = "body" | "quiet";

/** What a color draws while the theme does not set it: a value, or another token's at an opacity. */
export type ThemeTokenDefault = { color: string; alpha: number } | { follows: string; alpha: number };

export type ThemeTokenRole =
  /** Words are drawn on it in `places`. `over`: what lies under it there, top first; under the last one is the desktop. */
  | { kind: "background"; places: readonly ThemePlace[]; over: readonly string[] }
  | { kind: "text"; level: ThemeTextLevel; places: readonly ThemePlace[] }
  | { kind: "border" | "fill" };

export interface ThemeTokenDefinition {
  key: string;
  group: string;
  light: ThemeTokenDefault;
  dark: ThemeTokenDefault;
  roles: readonly ThemeTokenRole[];
  summary: string;
}

export interface ReadingPair {
  text: string;
  /** The background the text sits on, then what lies under it, top first. */
  backgrounds: readonly string[];
  level: ThemeTextLevel;
}

export const TOKEN_BY_KEY: ReadonlyMap<string, ThemeTokenDefinition> = new Map(THEME_TOKENS.map((token) => [token.key, token]));

export function backgroundsIn(place: ThemePlace): string[][] {
  return THEME_TOKENS.flatMap(({ key, roles }) => roles.flatMap((role) => (role.kind === "background" && role.places.includes(place) ? [[key, ...role.over]] : [])));
}

/** Every text on every background of the places they share, in table order. A pair that two places share is measured once. */
export const READING_PAIRS: readonly ReadingPair[] = (() => {
  const pairs = new Map<string, ReadingPair>();
  for (const { place } of THEME_PLACES) {
    const backgrounds = backgroundsIn(place);
    for (const { key: text, roles } of THEME_TOKENS) {
      for (const role of roles) {
        if (role.kind !== "text" || !role.places.includes(place)) continue;
        for (const stack of backgrounds) {
          const name = `${text} ${stack[0]}`;
          if (!pairs.has(name)) pairs.set(name, { text, backgrounds: stack, level: role.level });
        }
      }
    }
  }
  return [...pairs.values()];
})();
