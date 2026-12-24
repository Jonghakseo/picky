/**
 * Small decisions of the review window, each named after its Swift source in Picky/HUD/Review/.
 */
import { changedLineCount } from "./diff";
import { UNCOMMITTED, BRANCH, supportsBranchScope, type FileDiff, type FileStatus, type ReviewRepository, type ReviewScope } from "./types";

/** `PickyReviewLimits`: what the Host's answers are cut at, which the notices name. */
export const REVIEW_LIMITS = {
  listedFiles: 50_000,
  fileBytes: 2 * 1024 * 1024,
  untrackedFileBytes: 1024 * 1024,
  listedCommits: 100,
} as const;

/** `PickyReviewCollapsePolicy.largeDiffLineThreshold`. */
export const LARGE_DIFF_LINES = 800;

const GENERATED_NAMES = new Set([
  "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "Cargo.lock",
  "Podfile.lock", "Gemfile.lock", "composer.lock", "poetry.lock", "Package.resolved", "go.sum",
]);
const GENERATED_SUFFIXES = [".xcstrings", ".min.js", ".min.css", ".map"];

export function isGeneratedPath(path: string): boolean {
  const components = path.split("/").filter((component) => component !== "");
  const name = components.pop();
  if (name === undefined) return false;
  return GENERATED_NAMES.has(name) || GENERATED_SUFFIXES.some((suffix) => name.endsWith(suffix))
    || components.some((component) => component === "Generated" || component === "dist");
}

export type CollapseReason = "large" | "generated" | "binary";

export function collapseReason(file: FileDiff): CollapseReason | undefined {
  if (file.isBinary) return "binary";
  if (isGeneratedPath(file.path)) return "generated";
  return changedLineCount(file) > LARGE_DIFF_LINES ? "large" : undefined;
}

export function startsCollapsed(file: FileDiff): boolean {
  const reason = collapseReason(file);
  return reason === "large" || reason === "generated";
}

export type EntryDestination = { readonly mode: "files" } | { readonly mode: "changes"; readonly scope: ReviewScope };

/** `PickyReviewEntryPolicy.automaticDestination`: undefined emptiness means that diff was not loaded. */
export function automaticDestination(found: { isGitRepository: boolean; uncommittedIsEmpty?: boolean; supportsBranchScope: boolean; branchIsEmpty?: boolean }): EntryDestination {
  if (!found.isGitRepository) return { mode: "files" };
  if (found.uncommittedIsEmpty === false) return { mode: "changes", scope: UNCOMMITTED };
  if (found.supportsBranchScope && found.branchIsEmpty === false) return { mode: "changes", scope: BRANCH };
  return { mode: "files" };
}

/** `PickyReviewEntryPolicy.effectiveScope`: a branch without a base, or a commit outside Git, falls back to uncommitted changes. */
export function effectiveScope(requested: ReviewScope, repository: ReviewRepository): ReviewScope {
  if (requested.kind === "branch" && !supportsBranchScope(repository)) return UNCOMMITTED;
  if ((requested.kind === "commit" || requested.kind === "range") && !repository.isGitRepository) return UNCOMMITTED;
  return requested;
}

/** `PickyReviewDeliveryPolicy.isRunning`: a review waits behind the current response only then. */
export function reviewWaitsForPickle(status: string | undefined): boolean {
  return status === "running" || status === "queued";
}

export type FileAction = "openInDefaultApp" | "revealInFinder" | "revealFolderInFinder" | "copyPath";

/** `PickyReviewFileMenuPolicy.entries`. A deleted file cannot be opened, and shows its folder. */
export function fileMenu(target: { isFolder: boolean; isKnownMissing: boolean }): { action: FileAction; isEnabled: boolean }[] {
  return [
    ...(target.isFolder ? [] : [{ action: "openInDefaultApp" as const, isEnabled: !target.isKnownMissing }]),
    { action: target.isKnownMissing ? "revealFolderInFinder" : "revealInFinder", isEnabled: true },
    { action: "copyPath", isEnabled: true },
  ];
}

/** `PickyReviewStatusSymbol`. */
export const STATUS_SYMBOLS = {
  added: "plus.circle",
  deleted: "minus.circle",
  renamed: "arrow.right.circle",
  modified: "plusminus.circle",
} as const satisfies Record<FileStatus, string>;

/** `PickyReviewSidebarWidthPolicy`: the saved width, or 300, within 200 to 640 and what the viewer's 420 leaves. */
export const SIDEBAR_WIDTH = { initial: 300, minimum: 200, maximum: 640, minimumContent: 420, step: 24 } as const;

export function sidebarWidth(saved: number | undefined, windowWidth: number): number {
  const upper = Math.max(SIDEBAR_WIDTH.minimum, Math.min(SIDEBAR_WIDTH.maximum, windowWidth - SIDEBAR_WIDTH.minimumContent));
  return Math.min(Math.max(saved ?? SIDEBAR_WIDTH.initial, SIDEBAR_WIDTH.minimum), upper);
}

/** `PickyReviewTimelineHeightPolicy`: without a dragged height the commits fit up to `fitFraction` of the sidebar. */
export const TIMELINE_HEIGHT = { fitFraction: 0.45, minimum: 120, minimumFileTree: 160, step: 24 } as const;

export function timelineHeight(height: number, sidebarHeight: number): number {
  const upper = Math.max(TIMELINE_HEIGHT.minimum, sidebarHeight - TIMELINE_HEIGHT.minimumFileTree);
  return Math.min(Math.max(height, TIMELINE_HEIGHT.minimum), upper);
}

/** `ByteCountFormatter` with the file style: decimal units, at most one digit after the point for MB. */
export function fileSizeText(bytes: number): string {
  return `${Number((bytes / 1_000_000).toFixed(1))} MB`;
}
