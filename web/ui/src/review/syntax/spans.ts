/** Colored ranges and where the viewers get them. The engine behind `SyntaxSource` can change without the viewers noticing. */
import type { DiffHunk } from "../model/types";
import type { SyntaxLanguage } from "./languages";

/** `PickySyntaxToken`: everything else keeps the plain text color. The index is what a span stores. */
export const SYNTAX_TOKENS = ["keyword", "string", "comment", "constant", "type", "function", "tag"] as const;
export type SyntaxToken = (typeof SYNTAX_TOKENS)[number];

/** Start, length and token index, three numbers per span, in UTF-16 units of the line. A nested span follows its parent. */
export type LineSpans = Uint32Array | readonly number[];

/** Colors by line index: of a hunk, or of a file from 0. */
export type SpansByLine = ReadonlyMap<number, LineSpans>;

/**
 * Hands out colors that are ready and starts work on the rest. A viewer draws plain text first and redraws the lines on
 * screen when `onReady` names their content.
 */
export interface SyntaxSource {
  /** Undefined until the colors are ready. */
  hunkSpans(hunk: DiffHunk, language: SyntaxLanguage): SpansByLine | undefined;
  fileSpans(lines: readonly string[], language: SyntaxLanguage): SpansByLine | undefined;
  onReady(listener: (content: DiffHunk["contentId"] | readonly string[]) => void): () => void;
}
