/**
 * The Windows wording. The string tables hold the Mac catalog's words; on Windows the keys of `i18n/windows/strings.json` are replaced,
 * and every other key keeps the Mac's text. `scripts/check-windows-wording.mjs` fails when a string that names the Mac has no entry.
 */
import { currentPlatform } from "picky:platform";
import windows from "../../i18n/windows/strings.json";
import { overrideStrings } from "../i18n";

/** A desktop page calls it once, before it draws. */
export function usePlatformStrings(): void {
  if (currentPlatform().windows) overrideStrings(windows);
}
