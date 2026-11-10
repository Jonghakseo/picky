/**
 * The line under the room header: where this Pickle works and what it changed.
 *
 * Swift sources: `PickyConversationContextSummaryPolicy` and `PickyConversationUncommittedDiffPolicy`
 * (Picky/HUD/Conversation/PickyConversationContextLineView.swift). The row reads "repository - branch", the uncommitted line
 * counts as a chip, and the ahead and behind counts. The branch total and the pull request live in the work panel and are not
 * repeated here. The data is the same `session.gitSummary` answer the work panel reads (`git-summary.ts`).
 */
import type { SessionStatus } from "../../../../src/protocol";
import { changesTabCounts, gitSummaryPresentation, type GitMetricPair, type GitSummary } from "./git-summary";

export interface ContextLine {
  /** The repository's name, else the working folder's name. */
  workspace?: string;
  /** The branch, with `*` only when the tree is dirty and no line count shows it. */
  branch?: string;
  /** The working tree against `HEAD`; absent when clean or when nothing countable changed. */
  uncommitted?: GitMetricPair;
  ahead: number;
  behind: number;
}

/** The last path component of the working folder; a root or empty path has none. */
export function folderName(cwd: string | undefined): string | undefined {
  const path = cwd?.trim().replace(/\/+$/, "") ?? "";
  const name = path.slice(path.lastIndexOf("/") + 1).trim();
  return name.length > 0 ? name : undefined;
}

/** Null when there is nothing to say: no repository and no folder. */
export function contextLine(summary: GitSummary | null, cwd: string | undefined): ContextLine | null {
  const presentation = summary ? gitSummaryPresentation(summary) : undefined;
  const workspace = presentation?.repositoryName ?? folderName(cwd);
  const branch = presentation?.branchLabel;
  const uncommitted = summary?.hasUncommittedChanges ? changesTabCounts(summary).uncommitted : undefined;
  const ahead = presentation?.ahead ?? 0;
  const behind = presentation?.behind ?? 0;
  if (!workspace && !branch && !uncommitted && ahead === 0 && behind === 0) return null;
  return {
    ...(workspace ? { workspace } : {}),
    ...(branch ? { branch } : {}),
    ...(uncommitted ? { uncommitted } : {}),
    ahead,
    behind,
  };
}

function isLive(status: SessionStatus | undefined): boolean {
  return status === "running" || status === "queued";
}

/**
 * The summary is asked for when the room opens and again when a run ends, which is when its work has landed: no polling.
 * `undefined` is a snapshot that has not arrived yet.
 */
export function runJustEnded(previous: SessionStatus | undefined, next: SessionStatus | undefined): boolean {
  return isLive(previous) && next !== undefined && !isLive(next);
}
