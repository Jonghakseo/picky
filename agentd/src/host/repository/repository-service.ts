// The Host's repository service: answers every query in contracts/repository/README.md and runs
// push and pull. It replaced the Mac's own git work (the git code of Picky/Sessions/PickyGitRepositoryStatus.swift and
// Picky/HUD/Review/PickyReviewGitService.swift, deleted in step 3a-3c) and gives the answers recorded from it. Nothing
// here imports Host routing, relay, or server code: it moves into a worker thread in step 3a-3.

import os from "node:os";
import { decodeUtf8Lossy } from "../../domain/repository/file-content.js";
import { GitContext } from "./git-context.js";
import { REMOTE_TIMEOUT_MS } from "./process-runner.js";
import {
  listBranches,
  listCommitHashes,
  listCommits,
  listFiles,
  loadDiff,
  namedRepository,
  probeDocument,
  probeRepository,
  readRepositoryFile,
  workingTreeSummary,
} from "./review-queries.js";
import {
  RepositoryQueryError,
  type RepositoryDocument,
  type RepositoryErrorDocument,
  type RepositoryQuery,
  type RepositoryServiceDeps,
} from "./repository-types.js";
import { pullRequestQuery } from "./pull-request-query.js";
import { summaryQuery } from "./summary-query.js";

/**
 * Answers one query about the repository at `cwd`. Never rejects: a failure is an error document
 * (`folderMissing`, `notGitRepository`, `noBranchBase`, `gitFailed`, `resultTooLarge`). The
 * answer is built from git's output order, never from the order commands finish in.
 */
export async function queryRepository(deps: RepositoryServiceDeps, cwd: string, query: RepositoryQuery): Promise<RepositoryDocument> {
  try {
    return await answer(new GitContext(deps), cwd, query);
  } catch (error) {
    return errorDocument(query.kind, error);
  }
}

async function answer(git: GitContext, cwd: string, query: RepositoryQuery): Promise<RepositoryDocument> {
  if (query.kind === "summary") return summaryQuery(git, cwd);
  if (query.kind === "pullRequest") return pullRequestQuery(git, cwd, query);

  if (query.kind === "probe") {
    const probed = await probeRepository(git, cwd);
    if (probed === undefined) throw new RepositoryQueryError("folderMissing");
    return probeDocument(probed);
  }

  // Every other query names the repository by what the client's probe answered: no git runs to find it again.
  const repository = await namedRepository(cwd, query.repository);
  switch (query.kind) {
    case "diff":
      return loadDiff(git, repository, query.scope, query.limits);
    case "commits":
      return listCommits(git, repository, query.branch);
    case "commitHashes":
      return listCommitHashes(git, repository, query.branch);
    case "branches":
      return listBranches(git, repository);
    case "workingTreeSummary":
      return workingTreeSummary(git, repository);
    case "files":
      return listFiles(git, repository, query.revision);
    case "file":
      return readRepositoryFile(git, repository, query.path, query.revision);
  }
}

function errorDocument(kind: RepositoryQuery["kind"], error: unknown): RepositoryErrorDocument {
  if (error instanceof RepositoryQueryError) {
    return { kind, error: { code: error.code, ...(error.message === error.code ? {} : { message: error.message }) } };
  }
  // A bug or an unexpected I/O failure must not take the Host's worker down with it.
  return { kind, error: { code: "gitFailed", message: error instanceof Error ? error.message : String(error) } };
}

export type RepositoryRemoteAction = "push" | "pull";

export interface RepositoryRemoteResult {
  /** -1 when git could not run, ran out of time, or was cancelled. */
  exitCode: number;
  /** git's stderr then stdout, each trimmed, joined by a newline. */
  output: string;
}

/**
 * `git push` or `git pull` in `cwd`, like the Mac's `runCommand`: the `remote` lane, 300 seconds,
 * the environment unchanged (no `GIT_OPTIONAL_LOCKS`), stderr then stdout as the output.
 */
export async function runRepositoryRemote(
  deps: RepositoryServiceDeps,
  cwd: string,
  action: RepositoryRemoteAction,
): Promise<RepositoryRemoteResult> {
  const args = [action];
  const result = await deps.runner.run({
    lane: "remote",
    command: "git",
    args,
    cwd,
    timeoutMs: REMOTE_TIMEOUT_MS,
    // Push progress goes to stderr; keep the whole of it.
    maxStderrBytes: 1024 * 1024,
    disablesOptionalLocks: false,
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  const command = `git -C ${cwd} ${args.join(" ")}`;
  if (result.spawnError !== undefined) return { exitCode: -1, output: result.spawnError };
  if (result.cancelled) return { exitCode: -1, output: `cancelled: ${command}` };
  if (result.timedOut) return { exitCode: -1, output: `subprocess timed out after ${REMOTE_TIMEOUT_MS / 1000}s: ${command}` };
  const output = [result.stderr, decodeUtf8Lossy(result.stdout)]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n");
  return { exitCode: result.exitCode ?? signalNumber(result.signal), output };
}

/** Swift's `terminationStatus` for a process a signal ended is the signal's number. */
function signalNumber(signal: NodeJS.Signals | null): number {
  return signal === null ? -1 : (os.constants.signals[signal] ?? -1);
}
