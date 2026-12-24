// The HUD chip's summary, ported command by command from `loadSynchronously` in
// Picky/Sessions/PickyGitRepositoryStatus.swift (that git code was deleted in step 3a-3c), plus the two helpers the review window shares with
// it (`branchBase`, `countUntrackedTextLines`).

import path from "node:path";
import { parseAheadBehind, parseNullSeparatedPaths, parseNumstatTotals } from "../../domain/repository/git-output.js";
import { branchWebUrl, convertRemoteUrlToWeb, repositoryNameFromRemoteUrl, repositoryNameFromWebUrl } from "../../domain/repository/remote-url.js";
import { toForwardSlashes } from "../../platform/paths.js";
import type { GitContext } from "./git-context.js";
import { FILE_READ_CONCURRENCY, MAX_UNTRACKED_FILES, isDirectory, mapConcurrently, untrackedLineCount } from "./plain-files.js";
import type { ProcessLane } from "./process-runner.js";
import { RepositoryQueryError, type RepositorySummaryDocument } from "./repository-types.js";

/**
 * Refs tried, in order, to find where this branch forked from the default branch. `origin/HEAD` is
 * what `git clone` sets up; the named fallbacks cover repositories where nobody ran
 * `git remote set-head`.
 */
const BRANCH_BASE_REF_CANDIDATES = ["origin/HEAD", "origin/main", "origin/master"] as const;

export interface BranchBase {
  ref: string;
  commit: string;
}

/** The ref and merge-base commit the branch total is measured from. The review window uses the same lookup. */
export async function branchBase(git: GitContext, lane: ProcessLane, cwd: string): Promise<BranchBase | undefined> {
  for (const ref of BRANCH_BASE_REF_CANDIDATES) {
    const commit = ((await git.background(lane, ["merge-base", ref, "HEAD"], cwd, true)) ?? "").trim();
    if (commit !== "") return { ref, commit };
  }
  return undefined;
}

/**
 * Lines the untracked files add, as the chip counts them: at most 500 files, the first 1 MiB of
 * each, binary and unreadable files skipped. It runs `git ls-files` at the repository root: git
 * prints paths relative to the folder it runs in and lists only that folder's files, so from a
 * subfolder the paths would not join to the root and the files outside it would be missed. From
 * the root the answer for a Pickle in a subfolder equals the root folder's, like the tracked numbers.
 */
export async function countUntrackedTextLines(git: GitContext, lane: ProcessLane, topLevel: string): Promise<number> {
  const raw = (await git.background(lane, ["ls-files", "--others", "--exclude-standard", "-z"], topLevel, true)) ?? "";
  const paths = parseNullSeparatedPaths(raw).slice(0, MAX_UNTRACKED_FILES);
  const counts = await mapConcurrently(paths, FILE_READ_CONCURRENCY, async (relativePath) => {
    git.throwIfCancelled();
    return untrackedLineCount(path.join(topLevel, relativePath));
  });
  return counts.reduce<number>((total, count) => total + (count ?? 0), 0);
}

export async function summaryQuery(git: GitContext, cwd: string): Promise<RepositorySummaryDocument> {
  const folder = cwd.trim();
  const topLevel = await requireWorkTree(git, folder);

  const [originOutput, branchName, statusOutput, trackedOutput, untrackedInsertions, aheadBehindOutput] = await Promise.all([
    git.background("summary", ["remote", "get-url", "origin"], folder, true),
    currentBranchName(git, folder),
    git.background("summary", ["status", "--porcelain"], folder),
    git.background("summary", ["diff", "--numstat", "HEAD", "--"], folder, true),
    countUntrackedTextLines(git, "summary", topLevel),
    git.background("summary", ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], folder, true),
  ]);

  // Kept as the raw value so a non-web origin (local path, unusual host) still counts as "has a
  // remote" even when it cannot become a link.
  const originRemoteUrl = (originOutput ?? "").trim();
  const remoteWebUrl = originRemoteUrl === "" ? undefined : convertRemoteUrlToWeb(originRemoteUrl);
  const tracked = parseNumstatTotals(trackedOutput ?? "");
  const position = parseAheadBehind(aheadBehindOutput ?? "");
  // Two extra processes per refresh in the common case, so it is skipped without an origin.
  const branchDiff = originRemoteUrl === "" ? undefined : await loadBranchDiff(git, folder, untrackedInsertions);
  const branchLink = remoteWebUrl === undefined ? undefined : branchWebUrl(remoteWebUrl, branchName);

  return {
    kind: "summary",
    repositoryName: repositoryNameOf(remoteWebUrl, originRemoteUrl, topLevel),
    branchName,
    hasUncommittedChanges: (statusOutput ?? "").trim() !== "",
    insertions: tracked.insertions + untrackedInsertions,
    deletions: tracked.deletions,
    aheadCount: position.ahead,
    behindCount: position.behind,
    ...(branchDiff ? { branchDiff } : {}),
    ...(remoteWebUrl === undefined ? {} : { remoteWebURL: remoteWebUrl }),
    ...(branchLink === undefined ? {} : { branchWebURL: branchLink }),
  };
}

/**
 * The chip's repository name: the web URL's last segment; for an origin that cannot become a web
 * URL (a local path, an unusual host) the origin's own last segment; the folder name without an origin.
 */
function repositoryNameOf(remoteWebUrl: string | undefined, originRemoteUrl: string, topLevel: string): string {
  if (remoteWebUrl !== undefined) return repositoryNameFromWebUrl(remoteWebUrl) ?? path.basename(topLevel);
  return repositoryNameFromRemoteUrl(toForwardSlashes(originRemoteUrl)) ?? path.basename(topLevel);
}

async function loadBranchDiff(git: GitContext, cwd: string, untrackedInsertions: number): Promise<RepositorySummaryDocument["branchDiff"]> {
  const base = await branchBase(git, "summary", cwd);
  if (!base) return undefined;
  const stats = parseNumstatTotals((await git.background("summary", ["diff", "--numstat", base.commit, "--"], cwd, true)) ?? "");
  return { insertions: stats.insertions + untrackedInsertions, deletions: stats.deletions };
}

/** The repository's top level, or the error the chip shows nothing for. */
async function requireWorkTree(git: GitContext, folder: string): Promise<string> {
  if (folder === "" || !(await isDirectory(folder))) throw new RepositoryQueryError("folderMissing");
  const inside = ((await git.background("summary", ["rev-parse", "--is-inside-work-tree"], folder)) ?? "").trim();
  if (inside !== "true") throw new RepositoryQueryError("notGitRepository");
  const topLevel = ((await git.background("summary", ["rev-parse", "--show-toplevel"], folder)) ?? "").trim();
  if (topLevel === "") throw new RepositoryQueryError("notGitRepository");
  return topLevel;
}

async function currentBranchName(git: GitContext, cwd: string): Promise<string> {
  const branch = ((await git.background("summary", ["branch", "--show-current"], cwd)) ?? "").trim();
  if (branch !== "") return branch;
  const shortHash = ((await git.background("summary", ["rev-parse", "--short", "HEAD"], cwd, true)) ?? "").trim();
  return shortHash === "" ? "detached" : shortHash;
}
