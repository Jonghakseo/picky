/** Where a comment on some lines points. Port of `PickyReviewDraftAnchor` (PickyReviewDiffTable.swift). */
import { lineAnchor, type DiffLine, type LineAnchor, type LineSide } from "./types";

/**
 * In one column, any line of the new side anchors there, so the comment also shows in the Files viewer; removed lines alone
 * anchor on the old side. Side by side, `side` is the half the selection started in. A removed line of a renamed file carries
 * the name it had, because that is where its number counts.
 */
export function draftAnchor(file: { path: string; previousPath?: string }, lines: readonly DiffLine[], side?: LineSide): LineAnchor | undefined {
  const numbers = (on: LineSide): number[] => lines.filter((line) => line.kind !== (on === "old" ? "addition" : "deletion")).map((line) => (on === "old" ? line.oldNumber : line.newNumber));
  const chosen = side ?? (numbers("new").length > 0 ? "new" : "old");
  const covered = numbers(chosen);
  if (covered.length === 0) return undefined;
  return lineAnchor({
    path: file.path,
    ...(chosen === "old" && file.previousPath !== undefined ? { sourcePath: file.previousPath } : {}),
    side: chosen,
    startLine: covered.reduce((a, b) => Math.min(a, b)),
    endLine: covered.reduce((a, b) => Math.max(a, b)),
  });
}

/** What `CharacterSet.whitespaces` holds: tabs and every space of Unicode, the zero-width one too, and no line break. */
const OUTER_SPACES = /^[\t\p{Zs}\u200b]+|[\t\p{Zs}\u200b]+$/gu;

/** The first three commented lines, trimmed: the quote the Pickle reads. */
export function draftExcerpt(texts: readonly string[]): string {
  return texts.slice(0, 3).map((text) => text.replace(OUTER_SPACES, "")).join("\n");
}
