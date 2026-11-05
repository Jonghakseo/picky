/**
 * The terms of a meeting's context (what the user told about it, written as Markdown): its pieces between line breaks, commas, and
 * semicolons ("마야(PM), 하르샤, Altos 결제 연동"), short ones only. The Host adds them to the transcriber's vocabulary, a list of words
 * to expect rather than instructions, so a long sentence stays out; the primary uses them to find memories about the same people and names.
 * Markdown syntax is not a word to expect: heading lines go, and list markers, checkboxes, quote marks, bold marks, and backticks are
 * stripped before the pieces are cut.
 */
export function contextTerms(context: string | undefined): string[] {
  if (!context) return [];
  return context.split(/\r\n?|\n/u)
    .filter((line) => !/^\s*#/u.test(line))
    .map((line) => line
      .replace(/^\s*(?:>\s*)*/u, "")
      .replace(/^(?:[-*+•]|\d+[.)])\s+/u, "")
      .replace(/^\[[ xX]\]\s*/u, "")
      .replace(/\*\*|__|`/gu, ""))
    .flatMap((line) => line.split(/[,;·、]+/u))
    .map((piece) => piece.replace(/^[-*•\s]+/u, "").trim())
    .filter((piece) => piece !== "" && [...piece].length <= 40)
    .slice(0, 30);
}

/** The context as stored: line breaks made plain and the ends trimmed; empty text clears it. */
export function meetingContext(text: string): string | null {
  const context = text.replace(/\r\n?/g, "\n").trim();
  return context === "" ? null : context;
}
