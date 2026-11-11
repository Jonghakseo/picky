/**
 * The title of a Pickle nobody has named yet.
 *
 * The daemon stores it in English ("New Pickle · <folder>") because it does not know the
 * language of the screen that will show it: the Mac app and each phone choose their own.
 * So the stored title never changes, and each client swaps the leading word for its
 * translation when it draws the title. `contracts/pickle-placeholder-title/cases.json`
 * keeps this file, the Mac app (`PickyPlaceholderPickleTitle.swift`), and the phone agreeing.
 */
import type { PickyContextPacket } from "../protocol.js";

const WORD = "New Pickle";
const SEPARATOR = " · ";

export function titleForEmptyPickleSession(context: Pick<PickyContextPacket, "cwd">): string {
  const cwd = typeof context.cwd === "string" ? context.cwd.trim() : "";
  if (!cwd) return WORD;
  const basename = cwd.split(/[\\/]/).filter(Boolean).at(-1);
  return basename ? `${WORD}${SEPARATOR}${basename}` : WORD;
}

/** `title` with the placeholder's leading word in the client's language, or `title` unchanged when it is a real name. */
export function shownPickleTitle(title: string, word: string): string {
  if (title === WORD) return word;
  const prefix = `${WORD}${SEPARATOR}`;
  return title.startsWith(prefix) ? `${word}${SEPARATOR}${title.slice(prefix.length)}` : title;
}
