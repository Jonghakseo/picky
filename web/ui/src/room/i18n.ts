/**
 * Single import point for room copy.
 *
 * The room UI reads the same table as the rest of the PWA: catalog keys come
 * from `Picky/Resources/Localizable.xcstrings` so the wording matches the HUD,
 * and `remote.room.*` keys the Mac does not have live in `web/ui/i18n/`.
 * `web/phone/build.mjs` inlines the subset the source references.
 */
export { t, setLocale, currentLocale, formatString, resolveLocale } from "../i18n";
export type { Locale, Locale as RoomLocale } from "../i18n";

import { currentLocale } from "../i18n";

/** Locale as a value, for `toLocaleDateString` and friends. */
export function locale(): "ko" | "en" {
  return currentLocale();
}
