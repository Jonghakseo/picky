/**
 * What the review window shows, as values: scopes, versions, parsed diffs, comments and the anchors that tie them to lines.
 * Port of Picky/HUD/Review/PickyReviewModels.swift; the shapes on the wire are the Host's (./documents.ts).
 */

/**
 * `uncommitted` is the working tree against `HEAD`, `branch` the working tree against the merge-base, `commit` one commit
 * against its first parent, `range` a run from `from` (included) through `to`, or through the working tree without `to`.
 */
export type ReviewScope =
  | { readonly kind: "uncommitted" }
  | { readonly kind: "branch" }
  | { readonly kind: "commit"; readonly hash: string }
  | { readonly kind: "range"; readonly from: string; readonly to?: string };

/** A version of the files: a full commit hash, or the working tree. */
export type Revision = "workingTree" | { readonly commit: string };

export const UNCOMMITTED: ReviewScope = { kind: "uncommitted" };
export const BRANCH: ReviewScope = { kind: "branch" };

/** `EMPTY_TREE_HASH` in agentd/src/domain/repository/git-output.ts: the old side before the first commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function sameScope(a: ReviewScope | undefined, b: ReviewScope | undefined): boolean {
  return a !== undefined && b !== undefined && scopeKey(a) === scopeKey(b);
}

/** One string per scope, for caches. */
export function scopeKey(scope: ReviewScope): string {
  if (scope.kind === "commit") return `commit:${scope.hash}`;
  if (scope.kind === "range") return `range:${scope.from}..${scope.to ?? ""}`;
  return scope.kind;
}

export function revisionKey(revision: Revision): string {
  return revision === "workingTree" ? "workingTree" : revision.commit;
}

export function sameRevision(a: Revision | undefined, b: Revision | undefined): boolean {
  return a !== undefined && b !== undefined && revisionKey(a) === revisionKey(b);
}

/** The version this scope's new side numbers (`PickyReviewScope.revision`). */
export function scopeRevision(scope: ReviewScope): Revision {
  if (scope.kind === "commit") return { commit: scope.hash };
  if (scope.kind === "range" && scope.to !== undefined) return { commit: scope.to };
  return "workingTree";
}

/** The commits a scope names, which must still be in the history it was picked from (`namedCommits`). */
export function namedCommits(scope: ReviewScope): string[] {
  if (scope.kind === "commit") return [scope.hash];
  if (scope.kind === "range") return scope.to === undefined ? [scope.from] : [scope.from, scope.to];
  return [];
}

export type ReviewMode = "changes" | "files";
export type DiffLayout = "unified" | "split";
export type LineSide = "old" | "new";
export type LineKind = "context" | "addition" | "deletion";
export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface DiffLine {
  readonly kind: LineKind;
  /** 0 where the line does not exist on that side. */
  readonly oldNumber: number;
  readonly newNumber: number;
  readonly text: string;
}

export interface DiffHunk {
  readonly header: string;
  readonly lines: readonly DiffLine[];
  /** Known without building `lines`, which a collapsed file never needs. */
  readonly lineCount: number;
  /** Names the content, so a reload that leaves the hunk unchanged reuses its colors. */
  readonly contentId: string;
}

export interface FileDiff {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: FileStatus;
  readonly isBinary: boolean;
  /** Only the first part of the file was read. */
  readonly isTruncated: boolean;
  /** The file could not be read: an empty hunk list means "unknown", not "empty". */
  readonly isUnreadable: boolean;
  readonly oldMode?: string;
  readonly newMode?: string;
  readonly hunks: readonly DiffHunk[];
  readonly additions: number;
  readonly deletions: number;
}

export interface ReviewDiff {
  readonly scope: ReviewScope;
  /** In the sidebar's order, each path once. */
  readonly files: readonly FileDiff[];
  /** What the old side's line numbers count in. */
  readonly oldSideCommit: string;
}

export interface ReviewRepository {
  readonly root: string;
  readonly isGitRepository: boolean;
  readonly branchName?: string;
  /** Such as `origin/main`. */
  readonly baseRef?: string;
  readonly baseCommit?: string;
}

export function supportsBranchScope(repository: ReviewRepository): boolean {
  return repository.isGitRepository && repository.baseCommit !== undefined;
}

export interface FileListing {
  readonly paths: readonly string[];
  readonly isTruncated: boolean;
}

export type FileContent =
  | { readonly state: "text"; readonly lines: readonly string[]; readonly isTruncated: boolean }
  | { readonly state: "binary" | "missing" | "unreadable" };

/** The versions a viewer's line numbers count in. The Files viewer has no old side. */
export interface Numbering {
  readonly oldSide?: Revision;
  readonly newSide: Revision;
}

export function filesNumbering(revision: Revision): Numbering {
  return { newSide: revision };
}

export function diffNumbering(diff: ReviewDiff): Numbering {
  return { oldSide: { commit: diff.oldSideCommit }, newSide: scopeRevision(diff.scope) };
}

/** A line range on one side of one file, in one version of it (`PickyReviewLineAnchor`). */
export interface LineAnchor {
  /** The file as the viewers show it: its current path. */
  readonly path: string;
  /** The old side's own name of a renamed file. Only on the old side. */
  readonly sourcePath?: string;
  readonly side: LineSide;
  readonly startLine: number;
  readonly endLine: number;
  readonly revision: Revision;
}

export function lineAnchor(anchor: Omit<LineAnchor, "revision"> & { revision?: Revision }): LineAnchor {
  const { sourcePath, revision = "workingTree", ...rest } = anchor;
  return { ...rest, ...(sourcePath !== undefined && sourcePath !== anchor.path ? { sourcePath } : {}), revision };
}

function sideRevision(numbering: Numbering, side: LineSide): Revision | undefined {
  return side === "old" ? numbering.oldSide : numbering.newSide;
}

/** The anchor as a viewer numbered by `numbering` stores it; undefined for a side that viewer does not have. */
export function numberedAnchor(anchor: LineAnchor, numbering: Numbering): LineAnchor | undefined {
  const revision = sideRevision(numbering, anchor.side);
  return revision === undefined ? undefined : { ...anchor, revision };
}

export function anchorIsVisible(anchor: LineAnchor, numbering: Numbering): boolean {
  return sameRevision(sideRevision(numbering, anchor.side), anchor.revision);
}

export function anchorCovers(anchor: LineAnchor, path: string, side: LineSide, line: number, numbering: Numbering): boolean {
  return anchor.path === path && anchor.side === side && line >= anchor.startLine && line <= anchor.endLine && anchorIsVisible(anchor, numbering);
}

export interface ReviewComment {
  readonly id: string;
  readonly anchor: LineAnchor;
  /** The first commented lines, quoted in the message even if the file changes again. */
  readonly excerpt: string;
  readonly text: string;
  readonly isSent: boolean;
}

export interface ReviewDraft {
  /** One editor, from opening to closing: the page keeps its text box while this stays. */
  readonly id: string;
  /** Set when the editor edits a saved comment. */
  readonly editingCommentId?: string;
  readonly anchor: LineAnchor;
  readonly excerpt: string;
  /** The viewer that shows the editor; the other one never opens a second one for it. */
  readonly origin: ReviewMode;
}
