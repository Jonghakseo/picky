/**
 * What the reviewer did to the diff on screen: folded and viewed files, revealed lines, previews, comments and the open
 * editor. Each function returns the next state; the page keeps it, loads the documents and saves the unsent work.
 * Ports the view-state half of Picky/HUD/Review/PickyReviewStore.swift. Its loading half belongs to the page.
 */
import { canExpandContext, linesToReveal, matchesNewSide, revealContext, type ExpandDirection, type FileGaps } from "./context";
import { fileFingerprint, sameDiff } from "./diff";
import { startsCollapsed } from "./policies";
import { buildDiffRows, buildFileRows, type MarkdownPreview, type ReviewSnapshot, type RowCache } from "./rows";
import {
  anchorIsVisible, diffNumbering, filesNumbering, numberedAnchor, scopeRevision,
  type DiffLayout, type FileContent, type FileDiff, type LineAnchor, type Numbering, type ReviewComment, type ReviewDiff, type ReviewDraft, type ReviewMode, type ReviewScope, type Revision,
} from "./types";
import { languageForPath } from "../syntax/languages";

/** A changed file's text after the change, read once per diff when a reveal or a preview needs it. */
type NewSide = { readonly state: "loading" | "unavailable" } | { readonly state: "text"; readonly lines: readonly string[] };

export interface ReviewState {
  readonly mode: ReviewMode;
  readonly layout: DiffLayout;
  readonly wrapsLines: boolean;
  readonly scope: ReviewScope;
  /** Absent while it loads or after it failed. */
  readonly diff?: ReviewDiff;
  readonly openFile?: { readonly path: string; readonly revision: Revision; readonly content?: FileContent };
  readonly collapsedPaths: ReadonlySet<string>;
  /** Viewed files and the content they were viewed with. */
  readonly viewed: ReadonlyMap<string, string>;
  readonly previewPaths: ReadonlySet<string>;
  readonly revealed: ReadonlyMap<string, ReadonlySet<number>>;
  readonly newSides: ReadonlyMap<string, NewSide>;
  readonly comments: readonly ReviewComment[];
  readonly draft?: ReviewDraft;
  /** What the open editor holds. Typing changes only this, which no row reads. */
  readonly draftText: string;
}

export const INITIAL_STATE: ReviewState = {
  mode: "changes", layout: "unified", wrapsLines: false, scope: { kind: "uncommitted" }, collapsedPaths: new Set(), viewed: new Map(), previewPaths: new Set(),
  revealed: new Map(), newSides: new Map(), comments: [], draftText: "",
};

const added = <T>(set: ReadonlySet<T>, value: T): Set<T> => new Set(set).add(value);
const without = <T>(set: ReadonlySet<T>, value: T): Set<T> => new Set([...set].filter((item) => item !== value));
const withoutKey = <K, V>(map: ReadonlyMap<K, V>, key: K): Map<K, V> => new Map([...map].filter(([item]) => item !== key));

export function diffFile(state: ReviewState, path: string): FileDiff | undefined {
  return state.diff?.files.find((file) => file.path === path);
}

// The diff

/**
 * A diff arrived. The same changes read again keep every row. A viewed file whose diff changed needs another look; marks of
 * files this diff does not have wait for them. Files new to the window start folded when they are large, generated or viewed.
 */
export function receiveDiff(state: ReviewState, diff: ReviewDiff): ReviewState {
  if (state.diff && sameDiff(state.diff, diff)) return state;
  const known = new Set(state.diff?.files.map((file) => file.path));
  const collapsed = new Set(state.collapsedPaths);
  const viewed = new Map(state.viewed);
  for (const file of diff.files) {
    const mark = viewed.get(file.path);
    if (mark !== undefined && mark !== fileFingerprint(file, diff.scope)) {
      viewed.delete(file.path);
      collapsed.delete(file.path);
    }
    if (!known.has(file.path) && (startsCollapsed(file) || viewed.has(file.path))) collapsed.add(file.path);
  }
  return { ...state, diff, scope: diff.scope, viewed, collapsedPaths: collapsed, revealed: new Map(), newSides: new Map() };
}

/** Another scope was picked, or the diff failed: nothing of the old one stays. An editor with nothing typed closes. */
export function dropDiff(state: ReviewState, scope: ReviewScope): ReviewState {
  const { diff: _diff, ...rest } = closeEmptyDraft(state);
  return { ...rest, scope, revealed: new Map(), newSides: new Map() };
}

export function closeEmptyDraft(state: ReviewState): ReviewState {
  return state.draft && state.draftText.trim() === "" ? cancelDraft(state) : state;
}

export function toggleCollapsed(state: ReviewState, path: string): ReviewState {
  return { ...state, collapsedPaths: state.collapsedPaths.has(path) ? without(state.collapsedPaths, path) : added(state.collapsedPaths, path) };
}

export function expandFile(state: ReviewState, path: string): ReviewState {
  return state.collapsedPaths.has(path) ? { ...state, collapsedPaths: without(state.collapsedPaths, path) } : state;
}

/** Viewed files fold; taking the mark back opens them. */
export function toggleViewed(state: ReviewState, path: string): ReviewState {
  if (state.viewed.has(path)) return { ...state, viewed: withoutKey(state.viewed, path), collapsedPaths: without(state.collapsedPaths, path) };
  const file = diffFile(state, path);
  if (!file || !state.diff) return state;
  return { ...state, viewed: new Map(state.viewed).set(path, fileFingerprint(file, state.diff.scope)), collapsedPaths: added(state.collapsedPaths, path) };
}

/** Viewed files of the diff on screen. */
export function viewedCount(state: ReviewState): number {
  return state.diff?.files.filter((file) => state.viewed.has(file.path)).length ?? 0;
}

// Hidden lines and previews

/** What a click needs the page to read: the file after the change, or nothing when it is known, on its way, or cannot be read. */
export function needsNewSide(state: ReviewState, path: string): boolean {
  const file = diffFile(state, path);
  return file !== undefined && file.status !== "deleted" && !file.isBinary && !state.newSides.has(path);
}

export function newSideLoading(state: ReviewState, path: string): ReviewState {
  return { ...state, newSides: new Map(state.newSides).set(path, { state: "loading" }) };
}

/**
 * A diff was applied, a new one or the same again: the previews that are open need its text, which went with the diff before. What
 * could not be read is asked for again, as the preview promises. The page reads the files in `toRead`.
 */
export function previewsLoading(state: ReviewState): { state: ReviewState; toRead: string[] } {
  const newSides = new Map([...state.newSides].filter(([, side]) => side.state !== "unavailable"));
  const known: ReviewState = newSides.size === state.newSides.size ? state : { ...state, newSides };
  const toRead = (state.diff?.files ?? []).filter((file) => state.previewPaths.has(file.path) && canPreview(file) && needsNewSide(known, file.path)).map((file) => file.path);
  return { state: toRead.reduce(newSideLoading, known), toRead };
}

/**
 * The page read a file's new side. Text that is cut, unreadable, or no longer what the diff was made from reveals nothing;
 * `isStale` asks the page to mark the refresh button, because the file changed since.
 */
export function receiveNewSide(state: ReviewState, path: string, content: FileContent): { state: ReviewState; isStale: boolean } {
  const file = diffFile(state, path);
  if (!file || !state.diff) return { state, isStale: false };
  const usable = content.state === "text" && !content.isTruncated && matchesNewSide(file, content.lines);
  const side: NewSide = usable ? { state: "text", lines: content.lines } : { state: "unavailable" };
  return { state: { ...state, newSides: new Map(state.newSides).set(path, side) }, isStale: !usable && content.state === "text" && !content.isTruncated && scopeRevision(state.diff.scope) === "workingTree" };
}

/** Joins hidden lines to their hunks. Works once the new side is known; `first` names the gap. */
export function revealLines(state: ReviewState, path: string, first: number, direction: ExpandDirection): ReviewState {
  const file = diffFile(state, path);
  const side = state.newSides.get(path);
  if (!file || side?.state !== "text") return state;
  const revealed = state.revealed.get(path) ?? new Set<number>();
  const { gaps } = revealContext(file, side.lines, revealed);
  const hidden = [...gaps.above.values(), ...(gaps.below ? [gaps.below] : [])].find((gap) => gap.first === first);
  const range = hidden && linesToReveal(hidden, direction, side.lines.length);
  if (!range) return state;
  const next = new Set(revealed);
  for (let line = range[0]; line <= range[1]; line += 1) next.add(line);
  return { ...state, revealed: new Map(state.revealed).set(path, next) };
}

export const isMarkdownPath = (path: string): boolean => languageForPath(path) === "markdown";

export function canPreview(file: FileDiff): boolean {
  return isMarkdownPath(file.path) && !file.isBinary && !file.isUnreadable && file.status !== "deleted";
}

export function setPreview(state: ReviewState, path: string, isOn: boolean): ReviewState {
  if (!isMarkdownPath(path) || state.previewPaths.has(path) === isOn) return state;
  return { ...state, previewPaths: isOn ? added(state.previewPaths, path) : without(state.previewPaths, path) };
}

// Comments

export function openNumbering(state: ReviewState): Numbering {
  return filesNumbering(state.openFile?.revision ?? scopeRevision(state.scope));
}

export function changesNumbering(state: ReviewState): Numbering {
  return state.diff ? diffNumbering(state.diff) : filesNumbering(scopeRevision(state.scope));
}

export function pendingComments(state: ReviewState): ReviewComment[] {
  return state.comments.filter((comment) => !comment.isSent);
}

/** Comments the diff on screen can show on a file. */
export function commentCount(state: ReviewState, path: string): number {
  const numbering = changesNumbering(state);
  return state.comments.filter(({ anchor }) => anchor.path === path && anchorIsVisible(anchor, numbering)).length;
}

function draftIsOnScreen(state: ReviewState): boolean {
  if (!state.draft || state.draft.origin !== state.mode) return false;
  return snapshotOf(state).segments.some((segment) => segment.rows.some((row) => row.type === "draft"));
}

/** `blocked` means the open editor is on screen with text: it stays, and the viewer returns to it. */
export interface DraftResult {
  readonly state: ReviewState;
  readonly outcome: "opened" | "blocked" | "none";
}

/** An editor with text that is out of view cannot be reached, so its text becomes a comment instead of being lost. */
function makeRoom(state: ReviewState, newId: () => string): ReviewState | undefined {
  if (!state.draft || state.draftText.trim() === "") return state;
  return draftIsOnScreen(state) ? undefined : submitDraft(state, state.draftText, newId);
}

export function beginDraft(state: ReviewState, anchor: LineAnchor, excerpt: string, newId: () => string): DraftResult {
  const ready = makeRoom(state, newId);
  if (!ready) return { state, outcome: "blocked" };
  const numbered = numberedAnchor(anchor, state.mode === "files" ? openNumbering(state) : changesNumbering(state));
  if (!numbered) return { state: ready, outcome: "none" };
  return { state: { ...ready, draft: { id: newId(), anchor: numbered, excerpt, origin: state.mode }, draftText: "" }, outcome: "opened" };
}

export function beginEditing(state: ReviewState, id: string, newId: () => string): DraftResult {
  const comment = state.comments.find((item) => item.id === id);
  if (!comment || comment.isSent) return { state, outcome: "none" };
  const ready = state.draft?.editingCommentId === id ? state : makeRoom(state, newId);
  if (!ready) return { state, outcome: "blocked" };
  return { state: { ...ready, draft: { id: newId(), editingCommentId: id, anchor: comment.anchor, excerpt: comment.excerpt, origin: state.mode }, draftText: comment.text }, outcome: "opened" };
}

/** Saves the editor. An emptied edit keeps the original: deleting is its own action. */
export function submitDraft(state: ReviewState, text: string, newId: () => string): ReviewState {
  const { draft } = state;
  if (!draft) return state;
  const trimmed = text.trim();
  const edited = state.comments.some((comment) => comment.id === draft.editingCommentId);
  const comments = trimmed === "" ? state.comments
    : edited ? state.comments.map((comment) => (comment.id === draft.editingCommentId ? { ...comment, text: trimmed } : comment))
      : [...state.comments, { id: newId(), anchor: draft.anchor, excerpt: draft.excerpt, text: trimmed, isSent: false }];
  return cancelDraft({ ...state, comments });
}

export function cancelDraft({ draft: _draft, ...rest }: ReviewState): ReviewState {
  return { ...rest, draftText: "" };
}

/** Removes an unsent comment, and the editor that was editing it. */
export function deleteComment(state: ReviewState, id: string): ReviewState {
  if (!state.comments.some((comment) => comment.id === id && !comment.isSent)) return state;
  const next = { ...state, comments: state.comments.filter((comment) => comment.id !== id) };
  return state.draft?.editingCommentId === id ? cancelDraft(next) : next;
}

/**
 * The Pickle got `delivered`. Only what the message held is marked: a comment reworded meanwhile stays pending. One that is
 * being edited went out as it stood, so its editor now writes a new comment.
 */
export function markDelivered(state: ReviewState, delivered: readonly ReviewComment[]): ReviewState {
  const texts = new Map(delivered.map((comment) => [comment.id, comment.text]));
  const comments = state.comments.map((comment) => (texts.get(comment.id) === comment.text ? { ...comment, isSent: true } : comment));
  const editing = comments.find((comment) => comment.id === state.draft?.editingCommentId);
  if (!state.draft || !editing?.isSent) return { ...state, comments };
  const { editingCommentId: _id, ...draft } = state.draft;
  return { ...state, comments, draft };
}

// What the viewers draw

/** The diff with revealed lines joined to its hunks, and what is still hidden. */
export function shownDiff(state: ReviewState): { files: readonly FileDiff[]; gaps: ReadonlyMap<number, FileGaps> } {
  const gaps = new Map<number, FileGaps>();
  const files = (state.diff?.files ?? []).map((file, index) => {
    const side = state.newSides.get(file.path);
    // Gaps of a folded file are never drawn, and finding them builds its lines.
    if (side?.state === "unavailable" || !canExpandContext(file) || (state.collapsedPaths.has(file.path) && !side)) return file;
    const lines = side?.state === "text" ? side.lines : undefined;
    const revealed = state.revealed.get(file.path);
    const shown = lines ? joinRevealed(file, lines, revealed) : revealContext(file, undefined, NOTHING);
    if (shown.gaps.above.size > 0 || shown.gaps.below) gaps.set(index, shown.gaps);
    return shown.file;
  });
  return { files, gaps };
}

const NOTHING: ReadonlySet<number> = new Set();
const NO_LINES: readonly string[] = [];
/** Keeps a revealed file the same value while nothing about it changed, so its rows and colors are reused. */
const revealedFiles = new WeakMap<FileDiff, { lines: readonly string[]; revealed: ReadonlySet<number>; shown: ReturnType<typeof revealContext> }>();
function joinRevealed(file: FileDiff, lines: readonly string[], revealed: ReadonlySet<number> = NOTHING): ReturnType<typeof revealContext> {
  const known = revealedFiles.get(file);
  if (known && known.lines === lines && known.revealed === revealed) return known.shown;
  const shown = revealContext(file, lines, revealed);
  revealedFiles.set(file, { lines, revealed, shown });
  return shown;
}

function previewOf(state: ReviewState, file: FileDiff): MarkdownPreview | undefined {
  if (!state.previewPaths.has(file.path) || !canPreview(file)) return undefined;
  const side = state.newSides.get(file.path);
  if (side?.state === "text") return { state: "text", markdown: side.lines.join("\n") };
  return { state: side?.state === "unavailable" ? "unavailable" : "loading" };
}

const viewedSets = new WeakMap<ReadonlyMap<string, string>, ReadonlySet<string>>();
export function viewedPaths(state: ReviewState): ReadonlySet<string> {
  let set = viewedSets.get(state.viewed);
  if (!set) viewedSets.set(state.viewed, (set = new Set(state.viewed.keys())));
  return set;
}

export function snapshotOf(state: ReviewState, cache?: RowCache): ReviewSnapshot {
  const { mode, layout, wrapsLines, comments, draft, collapsedPaths, openFile } = state;
  const shared = { mode, layout, wrapsLines, comments, ...(draft ? { draft } : {}), collapsedPaths, viewedPaths: viewedPaths(state) };
  if (mode === "files") {
    const lines = openFile?.content?.state === "text" ? openFile.content.lines : NO_LINES;
    const numbering = openNumbering(state);
    const segments = openFile && lines.length > 0 ? [buildFileRows({ path: openFile.path, lines, numbering, comments, ...(draft ? { draft } : {}) })] : [];
    return { ...shared, layout: "unified", segments, files: [], lines, gaps: new Map(), previews: new Map(), numbering };
  }
  const { files, gaps } = shownDiff(state);
  const numbering = changesNumbering(state);
  const previews = new Map<number, MarkdownPreview>();
  if (state.previewPaths.size > 0) {
    files.forEach((file, index) => {
      const preview = previewOf(state, file);
      if (preview) previews.set(index, preview);
    });
  }
  const segments = buildDiffRows({ files, numbering, layout, collapsedPaths, comments, ...(draft ? { draft } : {}), gaps, previewFiles: new Set(previews.keys()) }, cache);
  return { ...shared, segments, files, lines: NO_LINES, gaps, previews, numbering, scope: state.scope };
}
