/**
 * What the review window says. Keys come from the Mac catalog; a count picks between its two plural forms, both named here so
 * the page's build finds them.
 */
import { currentLocale, t } from "../i18n";
import { hiddenCount, EXPAND_STEP, type ExpandDirection, type HiddenLines } from "./model/context";
import type { LoadFailure } from "./model/documents";
import { fileSizeText, REVIEW_LIMITS } from "./model/policies";
import { runContents, type RowRun, type Timeline } from "./model/timeline";
import { scopeRevision, type DiffLine, type FileDiff, type LineAnchor, type LineSide, type ReviewScope, type Revision } from "./model/types";

export { t };

const n = (count: number, one: string, other: string): string => t(count === 1 ? one : other, count);

export const counted = {
  files: (count: number) => n(count, "hud.review.sidebar.fileCount.one", "hud.review.sidebar.fileCount.other"),
  comments: (count: number) => n(count, "hud.review.sidebar.comments.one", "hud.review.sidebar.comments.other"),
  folderChanges: (count: number) => n(count, "hud.review.sidebar.folderChanges.one", "hud.review.sidebar.folderChanges.other"),
  listedFiles: (count: number) => n(count, "hud.review.sidebar.truncated.one", "hud.review.sidebar.truncated.other"),
  changedLines: (count: number) => n(count, "hud.review.collapsed.lines.one", "hud.review.collapsed.lines.other"),
  lines: (count: number) => n(count, "hud.review.file.lineCount.one", "hud.review.file.lineCount.other"),
  branchResults: (count: number) => n(count, "hud.review.branch.section.results.one", "hud.review.branch.section.results.other"),
  moreBranches: (count: number) => n(count, "hud.review.branch.more.one", "hud.review.branch.more.other"),
  sendComments: (count: number) => n(count, "hud.review.send.confirm.comments.one", "hud.review.send.confirm.comments.other"),
  commentsHeading: (count: number) => n(count, "hud.review.send.confirm.commentsHeading.one", "hud.review.send.confirm.commentsHeading.other"),
};

/** "+N −M" with a true minus sign (U+2212). */
export const minus = (count: number): string => `\u2212${count.toLocaleString(currentLocale())}`;
export const plus = (count: number): string => `+${count.toLocaleString(currentLocale())}`;

export function hiddenLabel(hidden: HiddenLines): string {
  const count = hiddenCount(hidden);
  return count === undefined ? t("hud.review.hiddenLines.more") : n(count, "hud.review.hiddenLines.count.one", "hud.review.hiddenLines.count.other");
}

export function expandTitle(direction: ExpandDirection): string {
  if (direction === "up") return t("hud.review.hiddenLines.expandUp", EXPAND_STEP);
  return direction === "down" ? t("hud.review.hiddenLines.expandDown", EXPAND_STEP) : t("hud.review.hiddenLines.expandAll");
}

/** Why a file entry shows no lines (`PickyReviewNoLinesNotice`), the most certain reason first. */
export function noLinesNotice(file: FileDiff): string {
  if (file.isUnreadable) return t("hud.review.file.unreadable");
  if (file.oldMode !== undefined && file.newMode !== undefined && file.oldMode !== file.newMode) return t("hud.review.notice.modeChanged", file.oldMode, file.newMode);
  return file.status === "renamed" ? t("hud.review.notice.renamedOnly") : t("hud.review.notice.emptyFile");
}

export const truncatedDiffNotice = (): string => t("hud.review.file.truncated", fileSizeText(REVIEW_LIMITS.untrackedFileBytes));
export const truncatedFileNotice = (): string => t("hud.review.file.truncated", fileSizeText(REVIEW_LIMITS.fileBytes));

export const statusLabel = (status: FileDiff["status"]): string =>
  ({ added: t("hud.review.status.added"), deleted: t("hud.review.status.deleted"), modified: t("hud.review.status.modified"), renamed: t("hud.review.status.renamed") })[status];

/** What a screen reader says for a diff line (`PickyReviewLineAccessibility`). An unchanged line on the left has its old number. */
export function lineLabel(line: DiffLine, side?: LineSide): string {
  if (line.kind === "addition") return t("hud.review.line.added", line.newNumber, line.text);
  if (line.kind === "deletion") return t("hud.review.line.removed", line.oldNumber, line.text);
  return t("hud.review.line.unchanged", side === "old" ? line.oldNumber : line.newNumber, line.text);
}

export function fileLineLabel(number: number, text: string, mark: "added" | "modified" | undefined, removedBefore: number): string {
  const label = mark === "added" ? t("hud.review.line.added", number, text) : mark === "modified" ? t("hud.review.line.modified", number, text) : t("hud.review.line.unchanged", number, text);
  return removedBefore > 0 ? `${label}, ${n(removedBefore, "hud.review.line.removedBefore.one", "hud.review.line.removedBefore.other")}` : label;
}

/** "Line 5", "Lines 5-9", with "(removed)" on the old side (`PickyReviewCommentPresentation.lineLabel`). */
export function anchorLabel(anchor: LineAnchor): string {
  const range = anchor.startLine === anchor.endLine ? t("hud.review.comment.line", anchor.endLine) : t("hud.review.comment.lines", anchor.startLine, anchor.endLine);
  return anchor.side === "old" ? t("hud.review.comment.removedLines", range) : range;
}

/** Outside the viewers the label also names the commit its numbers count in. */
export function versionedAnchorLabel(anchor: LineAnchor, shortHash: (hash: string) => string): string {
  return anchor.revision === "workingTree" ? anchorLabel(anchor) : t("hud.review.comment.linesAtCommit", anchorLabel(anchor), shortHash(anchor.revision.commit));
}

/** Git's own abbreviation when the commit is listed, otherwise seven characters (`PickyReviewStore.shortHash`). */
export function shortHashOf(commits: readonly { hash: string; shortHash: string }[]): (hash: string) => string {
  const known = new Map(commits.map((commit) => [commit.hash, commit.shortHash]));
  return (hash) => known.get(hash) ?? hash.slice(0, 7);
}

const onBranch = (viewedBranch: string | undefined, description: string): string => (viewedBranch === undefined ? description : t("hud.review.scope.onBranch", viewedBranch, description));

/** What a scope compares, for the toolbar and the message. Another branch's commits are named with it. */
export function scopeText(scope: ReviewScope, context: { baseRef?: string; viewedBranch?: string; shortHash: (hash: string) => string }): string {
  const describe = (): string => {
    if (scope.kind === "uncommitted") return t("hud.review.scope.uncommitted.detail");
    if (scope.kind === "branch") return t("hud.review.scope.branch.detail", context.baseRef ?? "origin");
    if (scope.kind === "commit") return t("hud.review.scope.commit.detail", context.shortHash(scope.hash));
    const from = context.shortHash(scope.from);
    return scope.to === undefined ? t("hud.review.scope.rangeToWorkingTree.detail", from) : t("hud.review.scope.range.detail", from, context.shortHash(scope.to));
  };
  return onBranch(context.viewedBranch, describe());
}

export function filesText(revision: Revision, context: { viewedBranch?: string; shortHash: (hash: string) => string }): string {
  return onBranch(context.viewedBranch, revision === "workingTree" ? t("hud.review.files.workingTree.detail") : t("hud.review.files.atCommit.detail", context.shortHash(revision.commit)));
}

export function emptyDiffTitle(scope: ReviewScope): string {
  return { uncommitted: t("hud.review.empty.uncommitted"), branch: t("hud.review.empty.branch"), commit: t("hud.review.empty.commit"), range: t("hud.review.empty.range") }[scope.kind];
}

/** The sentence for a failed load. No internal name or message of ours reaches the reader. */
export function failureText(failure: LoadFailure): string {
  switch (failure) {
    case "notGitRepository": return t("hud.changes.notGitRepository");
    case "noBranchBase": return t("hud.review.scope.branch.unavailable");
    case "resultTooLarge": return t("hud.review.error.tooLarge");
    case "folderMissing": return t("hud.changes.error", "the folder no longer exists");
    case "gitFailed": return t("hud.changes.error", "git could not answer");
    case "unreadableAnswer": return t("hud.changes.error", "the answer from Picky's background service could not be read");
    case "hostUnavailable": return t("hud.review.error.hostUnavailable");
  }
}

/** What the drag label and a screen reader say about a run of timeline rows. */
export function runText(rows: RowRun, timeline: Timeline): string {
  const { commits, includesWorkingTree } = runContents(rows, timeline);
  if (commits === 0) return t("hud.review.timeline.workingTree");
  return includesWorkingTree
    ? n(commits, "hud.review.timeline.commitsAndWorkingTree.one", "hud.review.timeline.commitsAndWorkingTree.other")
    : n(commits, "hud.review.timeline.commitCount.one", "hud.review.timeline.commitCount.other");
}

export function sendSummary(pendingCount: number, hasOverallNote: boolean): string {
  if (pendingCount === 0) return hasOverallNote ? t("hud.review.send.summary.overallOnly") : t("hud.review.send.summary.none");
  return hasOverallNote
    ? n(pendingCount, "hud.review.send.summary.commentsAndOverall.one", "hud.review.send.summary.commentsAndOverall.other")
    : n(pendingCount, "hud.review.send.summary.comments.one", "hud.review.send.summary.comments.other");
}

/** Which scope's new side a heading names, for `reviewMessage`. */
export const commentsIntro = (count: number): string => n(count, "hud.review.prompt.commentsIntro.one", "hud.review.prompt.commentsIntro.other");
export const isWorkingTreeScope = (scope: ReviewScope): boolean => scopeRevision(scope) === "workingTree";

/** "2 hr. ago" in the page's language, as `RelativeDateTimeFormatter` with the short style writes it. Unix seconds. */
export function relativeDate(seconds: number, now = Date.now()): string {
  const format = new Intl.RelativeTimeFormat(currentLocale(), { style: "short", numeric: "always" });
  const elapsed = seconds - now / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_557_600], ["month", 2_629_800], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60]];
  for (const [unit, length] of units) if (Math.abs(elapsed) >= length) return format.format(Math.trunc(elapsed / length), unit);
  return format.format(Math.trunc(elapsed), "second");
}
