/**
 * The commit timeline and the branch picker as values: which rows they show, which rows a scope covers, and which scope a run
 * of rows asks for. Port of Picky/HUD/Review/PickyReviewTimeline.swift.
 */
import { hudTokens } from "../../desktop/tokens/hud";
import type { ReviewBranch, ReviewCommit } from "./documents";
import { REVIEW_LIMITS } from "./policies";
import type { ReviewScope } from "./types";

export interface WorkingTreeSummary {
  readonly filesChanged: number;
  readonly additions: number;
  readonly deletions: number;
}

export const WORKING_TREE_ID = "working-tree";

/** The working tree's summary is undefined while it loads. */
export type TimelineNode =
  | { readonly id: typeof WORKING_TREE_ID; readonly commit?: undefined; readonly summary?: WorkingTreeSummary }
  | { readonly id: string; readonly commit: ReviewCommit };

export interface Timeline {
  /** Newest first. */
  readonly nodes: readonly TimelineNode[];
  /** Set when the rows are exactly the commits new since the base: the list ends with "branched from". */
  readonly baseRef?: string;
  /** The commit list was cut before it reached the base. */
  readonly isTruncated: boolean;
}

/** First and last row, both included. */
export type RowRun = readonly [top: number, bottom: number];

export function buildTimeline(input: { commits: readonly ReviewCommit[]; includesWorkingTree: boolean; summary?: WorkingTreeSummary; baseRef?: string }): Timeline {
  const fresh = input.commits.filter((commit) => !commit.isInBase);
  const isTruncated = input.commits.length >= REVIEW_LIMITS.listedCommits && fresh.length === input.commits.length;
  const baseRef = fresh.length > 0 && !isTruncated ? input.baseRef : undefined;
  const nodes: TimelineNode[] = input.includesWorkingTree ? [{ id: WORKING_TREE_ID, ...(input.summary ? { summary: input.summary } : {}) }] : [];
  for (const commit of baseRef === undefined ? input.commits : fresh) nodes.push({ id: commit.hash, commit });
  return { nodes, isTruncated, ...(baseRef === undefined ? {} : { baseRef }) };
}

function rowOf(timeline: Timeline, id: string): number | undefined {
  const index = timeline.nodes.findIndex((node) => node.id === id);
  return index < 0 ? undefined : index;
}

/** The rows a scope covers, or undefined when they are not all listed. */
export function timelineSelection(scope: ReviewScope, timeline: Timeline): RowRun | undefined {
  const workingTree = rowOf(timeline, WORKING_TREE_ID);
  const last = timeline.nodes.length - 1;
  switch (scope.kind) {
    case "uncommitted":
      return workingTree === undefined ? undefined : [workingTree, workingTree];
    case "branch":
      if (workingTree === undefined) return undefined;
      // A cut-off list cannot show where the branch starts, but the whole-branch diff covers every row it does show.
      return [workingTree, timeline.baseRef !== undefined || timeline.isTruncated ? last : workingTree];
    case "commit": {
      const row = rowOf(timeline, scope.hash);
      return row === undefined ? undefined : [row, row];
    }
    case "range": {
      const bottom = rowOf(timeline, scope.from);
      const top = scope.to === undefined ? workingTree : rowOf(timeline, scope.to);
      return bottom === undefined || top === undefined || top > bottom ? undefined : [top, bottom];
    }
  }
}

/** The scope a run of rows asks for. Whole runs map to the chip's scopes, so the totals match the HUD. */
export function scopeForRows([top, bottom]: RowRun, timeline: Timeline): ReviewScope | undefined {
  const [newest, oldest] = [timeline.nodes[top], timeline.nodes[bottom]];
  if (!newest || !oldest) return undefined;
  if (!oldest.commit) return newest.commit ? undefined : { kind: "uncommitted" };
  if (!newest.commit) {
    // Not the inverse of `timelineSelection`: every row of a cut-off list is a range from its oldest commit, not the branch.
    if (timeline.baseRef !== undefined && bottom === timeline.nodes.length - 1) return { kind: "branch" };
    return { kind: "range", from: oldest.commit.hash };
  }
  return top === bottom ? { kind: "commit", hash: newest.commit.hash } : { kind: "range", from: oldest.commit.hash, to: newest.commit.hash };
}

/** What a branch opens on: all of it when it has new commits, otherwise its newest row. */
export function defaultRows(timeline: Timeline): RowRun | undefined {
  if (timeline.nodes.length === 0) return undefined;
  return [0, timeline.baseRef === undefined ? 0 : timeline.nodes.length - 1];
}

/** The run after an arrow key. With Shift the end away from `anchor` moves. */
export function moveRows([top, bottom]: RowRun, anchor: number | undefined, delta: number, extending: boolean, count: number): { rows: RowRun; anchor: number } {
  if (count <= 0) return { rows: [top, bottom], anchor: top };
  const clamp = (row: number): number => Math.min(Math.max(row, 0), count - 1);
  if (!extending) {
    const next = clamp((delta < 0 ? top : bottom) + delta);
    return { rows: [next, next], anchor: next };
  }
  const fixed = anchor === top || anchor === bottom ? anchor : delta < 0 ? bottom : top;
  const next = clamp((fixed === top ? bottom : top) + delta);
  return { rows: [Math.min(fixed, next), Math.max(fixed, next)], anchor: fixed };
}

/** The run while one of its ends is dragged to `row`. The other end stays. */
export function dragRows([top, bottom]: RowRun, edge: "top" | "bottom", row: number): RowRun {
  return edge === "top" ? [Math.min(row, bottom), bottom] : [top, Math.max(row, top)];
}

/** How many commits a run holds, and whether the uncommitted changes are in it, for the drag label. */
export function runContents([top, bottom]: RowRun, timeline: Timeline): { commits: number; includesWorkingTree: boolean } {
  const nodes = timeline.nodes.slice(top, bottom + 1);
  const commits = nodes.filter((node) => node.commit).length;
  return { commits, includesWorkingTree: commits < nodes.length };
}

/** Holding an arrow key or dragging loads a diff only once the pick stays still this long (`selectLive`). */
export const TIMELINE_SETTLE_MS = 150;

// The branch picker (`PickyReviewBranchPickerPolicy`): dozens of local branches stay out of the way until they are searched.

export const RECENT_BRANCHES = hudTokens.reviewBranchPicker.recentLimit;
export const SEARCHED_BRANCHES = hudTokens.reviewBranchPicker.searchLimit;

export interface PickleFolder {
  readonly title: string;
  readonly cwd: string;
}

export type BranchDetail = { readonly kind: "none" | "thisPickle" | "base" } | { readonly kind: "pickle"; readonly title: string } | { readonly kind: "date"; readonly date: number };

export interface BranchRow {
  readonly name: string;
  readonly detail: BranchDetail;
  readonly isPinned: boolean;
}

export interface BranchSection {
  readonly kind: "thisPickle" | "otherPickles" | "pinned" | "recent" | "results";
  readonly rows: readonly BranchRow[];
  /** Every match of a search, more than `rows` may show. */
  readonly total?: number;
}

export interface BranchPickerContent {
  readonly sections: readonly BranchSection[];
  /** Branches left out, which a search finds. */
  readonly hiddenCount: number;
}

/** `origin/main` names the local `main`. */
export function localBaseName(baseRef: string | undefined): string | undefined {
  if (baseRef === undefined) return undefined;
  const slash = baseRef.indexOf("/");
  return slash < 0 ? baseRef : baseRef.slice(slash + 1) || undefined;
}

/** Without `.`, `..`, doubled or trailing separators; Windows separators read as `/`. */
function normalFolder(path: string): string {
  const slashed = path.replaceAll("\\", "/");
  const parts: string[] = [];
  for (const part of slashed.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return (slashed.startsWith("/") ? "/" : "") + parts.join("/");
}

export function branchPicker(input: {
  branches: readonly ReviewBranch[];
  currentBranch?: string;
  baseRef?: string;
  pinned: readonly string[];
  otherPickles: readonly PickleFolder[];
  query: string;
}): BranchPickerContent {
  const base = localBaseName(input.baseRef);
  const pinned = new Set(input.pinned);
  const folders = input.otherPickles.map(({ title, cwd }) => ({ title, cwd: normalFolder(cwd) }));
  const owner = (branch: ReviewBranch): string | undefined => {
    if (branch.worktreePath === undefined) return undefined;
    const worktree = normalFolder(branch.worktreePath);
    return folders.find(({ cwd }) => cwd === worktree || cwd.startsWith(`${worktree}/`))?.title;
  };
  const detail = (branch: ReviewBranch): BranchDetail => {
    if (branch.name === input.currentBranch) return { kind: "thisPickle" };
    const title = owner(branch);
    if (title !== undefined) return { kind: "pickle", title };
    return branch.name === base ? { kind: "base" } : { kind: "date", date: branch.committerDate };
  };
  const row = (branch: ReviewBranch, shown = detail(branch)): BranchRow => ({ name: branch.name, detail: shown, isPinned: pinned.has(branch.name) });

  const query = input.query.trim().toLowerCase();
  if (query !== "") {
    const matches = input.branches.filter((branch) => branch.name.toLowerCase().includes(query));
    const rows = matches.slice(0, SEARCHED_BRANCHES).map((branch) => {
      const shown = detail(branch);
      // In results a Pickle's branch says only that a Pickle has it; the title is in the full list.
      return row(branch, shown.kind === "pickle" ? { kind: "pickle", title: "" } : shown);
    });
    return { sections: [{ kind: "results", rows, total: matches.length }], hiddenCount: 0 };
  }

  const used = new Set<string>();
  const sections: BranchSection[] = [];
  const take = (kind: BranchSection["kind"], rows: readonly BranchRow[]): void => {
    const fresh = rows.filter(({ name }) => !used.has(name) && used.add(name));
    if (fresh.length > 0) sections.push({ kind, rows: fresh });
  };
  // A detached HEAD is named by a short hash that is no branch; it is still where this Pickle is.
  if (input.currentBranch !== undefined) take("thisPickle", [{ name: input.currentBranch, detail: { kind: "none" }, isPinned: pinned.has(input.currentBranch) }]);
  take("otherPickles", input.branches.filter((branch) => owner(branch) !== undefined).map((branch) => row(branch)));
  const pins = input.pinned.flatMap((name) => input.branches.filter((branch) => branch.name === name));
  take("pinned", [...pins, ...input.branches.filter((branch) => branch.name === base && !pinned.has(branch.name))].map((branch) => row(branch)));
  take("recent", input.branches.filter((branch) => !used.has(branch.name)).slice(0, RECENT_BRANCHES).map((branch) => row(branch)));
  return { sections, hiddenCount: input.branches.filter((branch) => !used.has(branch.name)).length };
}
