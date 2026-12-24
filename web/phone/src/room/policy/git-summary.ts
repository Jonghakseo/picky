/**
 * The work panel's Git summary: the phone's copy of the HUD context line.
 *
 * Swift sources: `PickyConversationContextSummaryPolicy`,
 * `PickyConversationUncommittedDiffPolicy`, and `PickyGitChangeMetricsPresentation`
 * in `Picky/HUD/Conversation/PickyConversationContextLineView.swift`. The data is
 * the Host's `summary` repository document (contracts/repository/README.md), the
 * same answer the Mac's chip reads.
 */
export interface GitLineCounts {
  insertions: number;
  deletions: number;
}

export interface GitSummary {
  isGitRepo: boolean;
  repositoryName?: string;
  branchName?: string;
  hasUncommittedChanges: boolean;
  uncommitted: GitLineCounts;
  branch?: GitLineCounts;
  aheadCount: number;
  behindCount: number;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function lineCounts(value: unknown): GitLineCounts | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  return { insertions: count(record.insertions), deletions: count(record.deletions) };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

const NOT_A_REPOSITORY_CODES: ReadonlySet<string> = new Set(["notGitRepository", "folderMissing"]);

/**
 * Reads the Host's summary document. A folder that is not a repository (or is gone) reads as "not a repository", which the panel
 * hides. Any other failure of the question returns `null`, the same state as a query that failed. Anything unreadable, such as the
 * old daemon's summary shape an open tab may still receive from a newer gateway, reads as "not a repository" too, never as a crash.
 */
export function parseGitSummary(data: unknown): GitSummary | null {
  const record = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const error = record.error;
  if (error !== null && typeof error === "object") {
    const code = (error as Record<string, unknown>).code;
    return typeof code === "string" && NOT_A_REPOSITORY_CODES.has(code) ? NOT_A_REPOSITORY : null;
  }
  if (record.kind !== "summary") return NOT_A_REPOSITORY;
  const repositoryName = text(record.repositoryName);
  const branchName = text(record.branchName);
  const branch = lineCounts(record.branchDiff);
  return {
    isGitRepo: true,
    ...(repositoryName ? { repositoryName } : {}),
    ...(branchName ? { branchName } : {}),
    hasUncommittedChanges: record.hasUncommittedChanges === true,
    uncommitted: { insertions: count(record.insertions), deletions: count(record.deletions) },
    ...(branch ? { branch } : {}),
    aheadCount: count(record.aheadCount),
    behindCount: count(record.behindCount),
  };
}

const NOT_A_REPOSITORY: GitSummary = {
  isGitRepo: false,
  hasUncommittedChanges: false,
  uncommitted: { insertions: 0, deletions: 0 },
  aheadCount: 0,
  behindCount: 0,
};

export interface GitMetricPair {
  /** `+19`, absent when zero. */
  insertions?: string;
  /** `-3`, absent when zero. */
  deletions?: string;
}

export interface GitSummaryPresentation {
  repositoryName?: string;
  /** Branch with `*` only when the tree is dirty but no line count shows it. */
  branchLabel?: string;
  /** Whole branch since its fork; the uncommitted pair when there is no base to measure from. */
  total?: { pair: GitMetricPair; isBranch: boolean };
  /** Uncommitted subset, shown only beside a branch total it differs from. */
  uncommitted?: GitMetricPair;
  ahead: number;
  behind: number;
}

function pair(counts: GitLineCounts): GitMetricPair | undefined {
  const next: GitMetricPair = {
    ...(counts.insertions > 0 ? { insertions: `+${counts.insertions}` } : {}),
    ...(counts.deletions > 0 ? { deletions: `-${counts.deletions}` } : {}),
  };
  return next.insertions || next.deletions ? next : undefined;
}

function sameCounts(left: GitLineCounts, right: GitLineCounts): boolean {
  return left.insertions === right.insertions && left.deletions === right.deletions;
}

export function gitSummaryPresentation(summary: GitSummary): GitSummaryPresentation | undefined {
  if (!summary.isGitRepo) return undefined;
  const uncommittedPair = pair(summary.uncommitted);
  const branchLabel = summary.branchName
    ? summary.hasUncommittedChanges && !uncommittedPair
      ? `${summary.branchName}*`
      : summary.branchName
    : undefined;
  const branchPair = summary.branch ? pair(summary.branch) : undefined;
  const total = branchPair
    ? { pair: branchPair, isBranch: true }
    : !summary.branch && uncommittedPair
      ? { pair: uncommittedPair, isBranch: false }
      : undefined;
  const showUncommitted = Boolean(branchPair && uncommittedPair && summary.branch && !sameCounts(summary.branch, summary.uncommitted));
  return {
    ...(summary.repositoryName ? { repositoryName: summary.repositoryName } : {}),
    ...(branchLabel ? { branchLabel } : {}),
    ...(total ? { total } : {}),
    ...(showUncommitted && uncommittedPair ? { uncommitted: uncommittedPair } : {}),
    ahead: summary.aheadCount,
    behind: summary.behindCount,
  };
}

/** The counts beside the Changes tab's two scopes: each is the summary pair the scope's diff adds up to. */
export interface ChangesTabCounts {
  /** The working tree against `HEAD`: the summary's uncommitted pair. */
  uncommitted?: GitMetricPair;
  /** The working tree against the merge-base with the default branch; absent without a base. */
  branch?: GitMetricPair;
}

export function changesTabCounts(summary: GitSummary | null): ChangesTabCounts {
  if (!summary?.isGitRepo) return {};
  const uncommitted = pair(summary.uncommitted);
  const branch = summary.branch ? pair(summary.branch) : undefined;
  return { ...(uncommitted ? { uncommitted } : {}), ...(branch ? { branch } : {}) };
}

/**
 * `~/Documents/picky` for a path under a macOS home folder, like the HUD's
 * compact cwd. The phone never learns the Mac's home directory, so this reads
 * the `/Users/<name>` prefix instead.
 */
export function compactWorkspacePath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

export type GitRemoteAction = "push" | "pull";

/**
 * How a push or pull ended, as the HUD tells it (`PickyGitRemoteRunResult`): `failed` is reported, `unknown` is not, because the
 * wait ran out or the link dropped while git may well have finished. The summary, asked again, shows what happened.
 */
export type GitRemoteOutcome = "succeeded" | "failed" | "unknown" | "macOffline";

/** The phone's `session.gitRemote` result as an outcome. An answer it cannot read is `unknown`, never a failure. */
export function gitRemoteOutcome(
  result: { ok: true; data?: unknown } | { ok: false; error: { code: string } },
): GitRemoteOutcome {
  if (!result.ok) {
    if (result.error.code === "macOffline") return "macOffline";
    // The phone's own wait ran out: git is still running on the Mac.
    return result.error.code === "timeout" ? "unknown" : "failed";
  }
  const outcome = (result.data !== null && typeof result.data === "object" ? (result.data as Record<string, unknown>).outcome : undefined);
  return outcome === "succeeded" || outcome === "failed" ? outcome : "unknown";
}
