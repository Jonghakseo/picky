// The PR badge's question (step 3a-6 of docs/multi-platform-plan.md), ported from `loadSynchronously` in
// Picky/Sessions/PickyGitHubPullRequestStatus.swift (that `gh` code was deleted in step 3a-3c): run `gh pr list` in the session folder and let the policy
// (domain/repository/pull-request.ts) pick the one pull request that belongs to the branch.
//
// The badge is a hint, so every way `gh` can fail is "no pull request", as it is on the Mac: not installed, not logged in,
// offline, out of its six seconds, an exit code other than 0, output that is not the expected list. The only errors are the ones
// every query has: a folder that is gone (`folderMissing`), a cancelled query, and a request the Host refuses before `gh` starts
// (`gitFailed`): a branch that could read as an option or a range, or a repository address that is not an http(s) web URL.

import { decodeUtf8Lossy } from "../../domain/repository/file-content.js";
import { isGhRateLimitOutput } from "../../domain/repository/gh-rate-limit.js";
import { pullRequestListArguments, repositoryIdentity, resolvePullRequest } from "../../domain/repository/pull-request.js";
import { isCleanRevision, type GitContext } from "./git-context.js";
import { isDirectory } from "./plain-files.js";
import { PULL_REQUEST_TIMEOUT_MS } from "./process-runner.js";
import { RepositoryQueryError, type RepositoryPullRequestDocument, type RepositoryQuery } from "./repository-types.js";

export async function pullRequestQuery(
  git: GitContext,
  cwd: string,
  query: Extract<RepositoryQuery, { kind: "pullRequest" }>,
): Promise<RepositoryPullRequestDocument> {
  const folder = cwd.trim();
  if (folder === "" || !(await isDirectory(folder))) throw new RepositoryQueryError("folderMissing");
  refuseUnsafeRequest(query);
  // `gh` is never started for a request the policy cannot turn into arguments (no repository named, blank branch).
  const args = pullRequestListArguments(query.repositoryURL, query.branch);
  if (args === undefined) return { kind: "pullRequest" };

  git.throwIfCancelled();
  const result = await git.deps.runner.run({
    lane: "pullRequest",
    command: "gh",
    args,
    cwd: folder,
    timeoutMs: PULL_REQUEST_TIMEOUT_MS,
    // gh is not git: nothing to protect from an index refresh.
    disablesOptionalLocks: false,
    ...(git.deps.signal ? { signal: git.deps.signal } : {}),
  });
  if (result.cancelled) throw new RepositoryQueryError("gitFailed", "the query was cancelled");
  // Still "no pull request" for the badge; the marker lets the Host slow its own GitHub reads down.
  if (result.exitCode !== 0 && result.exitCode !== null && isGhRateLimitOutput(result.stderr)) return { kind: "pullRequest", rateLimited: true };
  if (result.spawnError !== undefined || result.timedOut || result.outputTruncated || result.exitCode !== 0) return { kind: "pullRequest" };

  const pullRequest = resolvePullRequest(decodeUtf8Lossy(result.stdout), query.repositoryURL, query.branch, query.artifactURLs);
  return pullRequest === undefined ? { kind: "pullRequest" } : { kind: "pullRequest", pullRequest };
}

/** The branch and the repository name reach `gh` as arguments, so they are checked before it starts. */
function refuseUnsafeRequest(query: Extract<RepositoryQuery, { kind: "pullRequest" }>): void {
  if (!isCleanRevision(query.branch)) throw new RepositoryQueryError("gitFailed", "the branch name is not valid");
  const repository = repositoryIdentity(query.repositoryURL);
  if (repository === undefined) return;
  const isWebUrl = /^https?:\/\//i.test(query.repositoryURL);
  if (!isWebUrl || [repository.host, repository.owner, repository.name].some((part) => part.startsWith("-"))) {
    throw new RepositoryQueryError("gitFailed", "the repository must be an http(s) web URL");
  }
}
