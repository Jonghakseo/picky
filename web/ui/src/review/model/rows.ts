/**
 * The rows both viewers draw. Ports `PickyReviewDiffRowBuilder`, `PickyReviewFileRowBuilder` and `PickyReviewCommentIndex`
 * (PickyReviewPolicies.swift). Rows are kept per file, so a comment or a fold rebuilds one file of a large diff.
 */
import { hudTokens } from "../../desktop/tokens/hud";
import type { FileGaps } from "./context";
import { splitRows } from "./inline-diff";
import { startsCollapsed } from "./policies";
import { anchorCovers, anchorIsVisible, type DiffLayout, type FileDiff, type LineSide, type Numbering, type ReviewComment, type ReviewDraft, type ReviewScope } from "./types";

export type ReviewRow =
  | { readonly type: "fileHeader" }
  /** Why a file shows no lines: folded because it is large or generated, binary, unreadable, or empty. */
  | { readonly type: "notice" }
  /** After the last hunk of a file that was only read in part. */
  | { readonly type: "truncated" }
  | { readonly type: "hunk"; readonly hunk: number }
  /** Unchanged lines hidden after a file's last hunk. */
  | { readonly type: "hiddenBelow" }
  | { readonly type: "preview" }
  | { readonly type: "line"; readonly hunk: number; readonly line: number }
  /** Side by side: line indexes in the hunk. An unchanged line has the same index twice, an empty half none. */
  | { readonly type: "split"; readonly hunk: number; readonly left?: number; readonly right?: number }
  /** A line of the open file, from 1. */
  | { readonly type: "fileLine"; readonly line: number }
  | { readonly type: "comment"; readonly id: string }
  | { readonly type: "draft" }
  | { readonly type: "gap" };

/** One file's rows. */
export interface RowSegment {
  readonly file: number;
  readonly path: string;
  readonly rows: readonly ReviewRow[];
  /** Longest drawn line in UTF-16 units. */
  readonly widest: number;
  /** Holds a comment or a preview, whose heights follow the viewer's width. */
  readonly hasCards: boolean;
}

/** Longer lines are cut, so a minified bundle never lays out thousands of characters. */
export const MAX_DRAWN_CHARACTERS = hudTokens.reviewDiffRowBuilder.maxDrawnCharacters;
/** The code is at least this wide for sideways scrolling. */
export const MIN_CODE_CHARACTERS = 80;

const [HEADER, NOTICE, TRUNCATED, HIDDEN_BELOW, PREVIEW, DRAFT, GAP] = (["fileHeader", "notice", "truncated", "hiddenBelow", "preview", "draft", "gap"] as const).map((type) => ({ type })) as [
  { type: "fileHeader" }, { type: "notice" }, { type: "truncated" }, { type: "hiddenBelow" }, { type: "preview" }, { type: "draft" }, { type: "gap" },
];

/** Comments by the last line they cover. The one being edited is left out: its editor takes its place. */
class CommentIndex {
  private readonly byKey = new Map<string, string[]>();
  readonly paths = new Set<string>();

  constructor(comments: readonly ReviewComment[], draft: ReviewDraft | undefined, numbering: Numbering) {
    for (const { id, anchor } of comments) {
      if (id === draft?.editingCommentId || !anchorIsVisible(anchor, numbering)) continue;
      const key = `${anchor.side}${anchor.endLine}:${anchor.path}`;
      const known = this.byKey.get(key);
      if (known) known.push(id);
      else this.byKey.set(key, [id]);
      this.paths.add(anchor.path);
    }
  }

  endingAt(path: string, side: LineSide, line: number): readonly string[] {
    return this.byKey.get(`${side}${line}:${path}`) ?? [];
  }
}

export interface DiffRowsInput {
  readonly files: readonly FileDiff[];
  readonly numbering: Numbering;
  readonly layout: DiffLayout;
  readonly collapsedPaths: ReadonlySet<string>;
  readonly comments: readonly ReviewComment[];
  readonly draft?: ReviewDraft;
  readonly gaps?: ReadonlyMap<number, FileGaps>;
  readonly previewFiles?: ReadonlySet<number>;
}

interface CachedSegment {
  readonly key: string;
  readonly file: FileDiff;
  readonly segment: RowSegment;
}

/** Remembers the rows of files nothing was attached to, by file value. One per viewer. */
export type RowCache = Map<string, CachedSegment>;

export function buildDiffRows(input: DiffRowsInput, cache?: RowCache): RowSegment[] {
  const comments = new CommentIndex(input.comments, input.draft, input.numbering);
  const draft = input.draft?.origin === "changes" ? input.draft : undefined;
  const segments = input.files.map((file, index): RowSegment => {
    const isPlain = !comments.paths.has(file.path) && draft?.anchor.path !== file.path;
    const hasMoreBelow = input.gaps?.get(index)?.below !== undefined;
    const isCollapsed = input.collapsedPaths.has(file.path);
    const isPreview = input.previewFiles?.has(index) === true;
    const key = `${index}|${input.layout}|${isCollapsed}|${isPreview}|${hasMoreBelow}`;
    const known = isPlain ? cache?.get(file.path) : undefined;
    if (known && known.key === key && known.file === file) return known.segment;
    const segment = fileSegment(index, file, { ...input, isCollapsed, isPreview, hasMoreBelow, index: comments, changesDraft: draft });
    if (isPlain) cache?.set(file.path, { key, file, segment });
    else cache?.delete(file.path);
    return segment;
  });
  if (cache && cache.size > input.files.length) {
    const paths = new Set(input.files.map((file) => file.path));
    for (const path of cache.keys()) if (!paths.has(path)) cache.delete(path);
  }
  return segments;
}

function fileSegment(
  index: number,
  file: FileDiff,
  input: DiffRowsInput & { isCollapsed: boolean; isPreview: boolean; hasMoreBelow: boolean; index: CommentIndex; changesDraft: ReviewDraft | undefined },
): RowSegment {
  const rows: ReviewRow[] = [HEADER];
  let widest = MIN_CODE_CHARACTERS;
  const draft = input.changesDraft;
  const attaches = draft?.anchor.path === file.path || input.index.paths.has(file.path);
  const done = (): RowSegment => {
    rows.push(GAP);
    return { file: index, path: file.path, rows, widest, hasCards: attaches || input.isPreview };
  };
  // Binary files and entries without lines (a mode change, a rename, an empty file) say why instead.
  if (file.isBinary || file.hunks.length === 0) {
    rows.push(NOTICE);
    return done();
  }
  if (input.isCollapsed) {
    if (startsCollapsed(file)) rows.push(NOTICE);
    // Folding hides the lines, not the fact that they are only the first part of the file.
    if (file.isTruncated) rows.push(TRUNCATED);
    return done();
  }
  if (input.isPreview) {
    rows.push(PREVIEW);
    return done();
  }
  /** Comments and the editor follow the last line they cover, on their side. An unchanged line is on both. */
  const attach = (side: LineSide, number: number): void => {
    for (const id of input.index.endingAt(file.path, side, number)) rows.push({ type: "comment", id });
    if (draft && draft.anchor.side === side && draft.anchor.endLine === number && anchorCovers(draft.anchor, file.path, side, number, input.numbering)) rows.push(DRAFT);
  };
  const measure = (text: string): void => {
    if (text.length > widest) widest = Math.min(text.length, MAX_DRAWN_CHARACTERS);
  };
  file.hunks.forEach((hunk, hunkIndex) => {
    rows.push({ type: "hunk", hunk: hunkIndex });
    if (input.layout === "unified") {
      hunk.lines.forEach((line, lineIndex) => {
        measure(line.text);
        rows.push({ type: "line", hunk: hunkIndex, line: lineIndex });
        if (attaches && line.kind !== "addition") attach("old", line.oldNumber);
        if (attaches && line.kind !== "deletion") attach("new", line.newNumber);
      });
      return;
    }
    for (const { left, right } of splitRows(hunk)) {
      rows.push({ type: "split", hunk: hunkIndex, ...(left === undefined ? {} : { left }), ...(right === undefined ? {} : { right }) });
      if (left !== undefined) {
        measure(hunk.lines[left]!.text);
        if (attaches) attach("old", hunk.lines[left]!.oldNumber);
      }
      if (right !== undefined) {
        measure(hunk.lines[right]!.text);
        if (attaches) attach("new", hunk.lines[right]!.newNumber);
      }
    }
  });
  if (input.hasMoreBelow) rows.push(HIDDEN_BELOW);
  if (file.isTruncated) rows.push(TRUNCATED);
  return done();
}

export interface FileRowsInput {
  readonly path: string;
  readonly lines: readonly string[];
  readonly numbering: Numbering;
  readonly comments: readonly ReviewComment[];
  readonly draft?: ReviewDraft;
}

/** The open file's rows. Comments show where their numbers count in this version. */
export function buildFileRows({ path, lines, numbering, comments, draft }: FileRowsInput): RowSegment {
  const index = new CommentIndex(comments, draft, numbering);
  const own = draft?.origin === "files" && draft.anchor.path === path && draft.anchor.side === "new" && anchorIsVisible(draft.anchor, numbering) ? draft : undefined;
  const rows: ReviewRow[] = [];
  let widest = MIN_CODE_CHARACTERS;
  for (let line = 1; line <= lines.length; line += 1) {
    rows.push({ type: "fileLine", line });
    widest = Math.max(widest, Math.min(lines[line - 1]!.length, MAX_DRAWN_CHARACTERS));
    if (index.paths.has(path)) for (const id of index.endingAt(path, "new", line)) rows.push({ type: "comment", id });
    if (own?.anchor.endLine === line) rows.push(DRAFT);
  }
  return { file: 0, path, rows, widest, hasCards: index.paths.has(path) };
}

export type MarkdownPreview = { readonly state: "loading" | "unavailable" } | { readonly state: "text"; readonly markdown: string };

/** Everything a viewer draws, replaced together, so a scroll in the middle of a refresh never meets half of it. */
export interface ReviewSnapshot {
  readonly mode: "changes" | "files";
  readonly segments: readonly RowSegment[];
  readonly files: readonly FileDiff[];
  /** The open file's text in the Files viewer. */
  readonly lines: readonly string[];
  readonly gaps: ReadonlyMap<number, FileGaps>;
  readonly previews: ReadonlyMap<number, MarkdownPreview>;
  readonly comments: readonly ReviewComment[];
  readonly draft?: ReviewDraft;
  readonly numbering: Numbering;
  readonly scope?: ReviewScope;
  readonly layout: DiffLayout;
  readonly wrapsLines: boolean;
  readonly collapsedPaths: ReadonlySet<string>;
  readonly viewedPaths: ReadonlySet<string>;
}
