// The characters Foundation calls white space. JavaScript's `trim()` and `\s` differ in U+0085, U+200B and U+FEFF.
const SPACES = "\\t \\u00A0\\u1680\\u2000-\\u200B\\u202F\\u205F\\u3000";
const NEWLINES = "\\n\\v\\f\\r\\u0085\\u2028\\u2029";

const EDGES = new RegExp(`^[${SPACES}${NEWLINES}]+|[${SPACES}${NEWLINES}]+$`, "gu");
const LINE_EDGES = new RegExp(`^[${SPACES}]+|[${SPACES}]+$`, "gu");
const NEWLINE = new RegExp(`[${NEWLINES}]`, "u");

/** `trimmingCharacters(in: .whitespacesAndNewlines)`. */
export function trimmed(text: string): string {
  return text.replace(EDGES, "");
}

/** `trimmingCharacters(in: .whitespaces)`: line breaks stay. */
export function trimmedSpaces(text: string): string {
  return text.replace(LINE_EDGES, "");
}

/** `components(separatedBy: .newlines)`: every line break character separates, so CR LF leaves an empty line. */
export function linesOf(text: string): string[] {
  return text.split(NEWLINE);
}

/** The text without surrounding white space, or undefined when nothing is left. */
export function presentText(text: string | undefined): string | undefined {
  return trimmed(text ?? "") || undefined;
}
