/**
 * Splitting a reply into messages a messenger accepts
 * (docs/remote-messenger-plan.md, "답 보내기").
 *
 * Cuts at a paragraph, then a line, then a space, and only mid-word when a
 * single word is longer than a message. Counts code points, so an emoji or a
 * Korean syllable is never cut in half. A code fence that a cut leaves open is
 * closed at the end of the piece and reopened at the start of the next, so
 * each piece renders on its own.
 */
const FENCE = "```";
/** A reopened fence keeps at most this much of its language, so the reopening line can never eat a piece. */
const MAX_FENCE_LANGUAGE = 32;

export function splitMessageText(text: string, limit: number): string[] {
  if (limit < 16) throw new Error("limit too small");
  const pieces: string[] = [];
  let rest = text.trim();
  // Leave room for a closing and an opening fence a cut may add.
  const budget = limit - (FENCE.length + 2) * 2;
  let reopen = "";
  while (rest.length > 0) {
    let source = reopen + rest;
    if ([...source].length <= limit) {
      pieces.push(source);
      break;
    }
    let cut = cutPoint(source, budget);
    // Every piece must take something from `rest`; one that would hold only the reopened fence is cut without it.
    if (cut <= reopen.length) {
      source = rest;
      cut = cutPoint(source, budget);
    }
    let piece = source.slice(0, cut).trimEnd();
    rest = source.slice(cut).trimStart();
    reopen = "";
    if (hasOpenFence(piece)) {
      const language = openFenceLanguage(piece);
      piece = `${piece}\n${FENCE}`;
      reopen = `${FENCE}${language}\n`;
    }
    pieces.push(piece);
  }
  return pieces.filter((piece) => piece.trim().length > 0);
}

/** Adds "(1/3)" style labels when there is more than one piece. */
export function labelPieces(pieces: readonly string[], label: (index: number, total: number) => string): string[] {
  if (pieces.length <= 1) return [...pieces];
  return pieces.map((piece, index) => `${label(index + 1, pieces.length)}\n${piece}`);
}

/** A piece's text without the "(1/3)" label `labelPieces` put on its first line, as Telegram hands it back in a reply. */
export function withoutPieceLabel(text: string): string {
  return text.replace(/^\(\d+\/\d+\)\n/, "");
}

function cutPoint(text: string, budget: number): number {
  // `budget` counts code points; convert to a UTF-16 index that never splits a surrogate pair.
  const codePoints = [...text];
  const hardEnd = codePoints.slice(0, budget).join("").length;
  const window = text.slice(0, hardEnd);
  const minimum = Math.floor(hardEnd / 2);
  for (const separator of ["\n\n", "\n", " "]) {
    const index = window.lastIndexOf(separator);
    if (index >= minimum) return index + separator.length;
  }
  return hardEnd;
}

function hasOpenFence(text: string): boolean {
  return (text.match(/^```/gm)?.length ?? 0) % 2 === 1;
}

function openFenceLanguage(text: string): string {
  const fences = [...text.matchAll(/^```([^\n`]*)$/gm)];
  return (fences.at(-1)?.[1] ?? "").trim().split(/\s/)[0].replace(/[^A-Za-z0-9_+-]/g, "").slice(0, MAX_FENCE_LANGUAGE);
}
