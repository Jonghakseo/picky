// The queries the Host's repository service answers and the documents it answers with
// (contracts/repository/README.md, docs/multi-platform-plan.md section 7). Plain data only: this
// module is loaded inside a worker thread later, so it imports no Host routing, relay, or server code.

import type { RepositoryDiffLimits } from "../../domain/repository/diff-limits.js";
import type { RepositoryBranch, RepositoryCommit } from "../../domain/repository/git-output.js";
import type { PullRequest } from "../../domain/repository/pull-request.js";
import type { RepositoryDiffDocument } from "../../domain/repository/unified-diff.js";
import type { UntrackedFileContent } from "./plain-files.js";
import type { ProcessRequest, ProcessResult } from "./process-runner.js";

export type RepositoryErrorCode = "folderMissing" | "notGitRepository" | "noBranchBase" | "gitFailed" | "resultTooLarge";

export type RepositoryDiffScope =
  | { kind: "uncommitted" }
  | { kind: "branch" }
  | { kind: "commit"; hash: string }
  /** No `to`: through the working tree. */
  | { kind: "range"; from: string; to?: string };

/** A file or listing as it was at a commit; absent means the working tree. */
export interface RepositoryRevision {
  kind: "commit";
  hash: string;
}

/**
 * What a client learned from its `probe` and sends with every other query (except `summary`), so the service starts no git to
 * find the repository again. The query's folder is that probe's `root`.
 */
export interface RepositoryFacts {
  isGitRepository: boolean;
  /** The probe's `baseRef`: a revision the client typed back, so the service checks it before git sees it. */
  baseRef?: string;
  /** The probe's `baseCommit`: an object hash. */
  baseCommit?: string;
}

export type RepositoryQuery =
  | { kind: "summary" }
  | { kind: "probe" }
  /** `limits` is for a client that takes only a small answer (the phone); the Mac sends none and gets the whole diff. */
  | { kind: "diff"; scope: RepositoryDiffScope; repository: RepositoryFacts; limits?: RepositoryDiffLimits }
  | { kind: "commits"; branch?: string; repository: RepositoryFacts }
  | { kind: "commitHashes"; branch?: string; repository: RepositoryFacts }
  | { kind: "branches"; repository: RepositoryFacts }
  | { kind: "workingTreeSummary"; repository: RepositoryFacts }
  | { kind: "files"; revision?: RepositoryRevision; repository: RepositoryFacts }
  | { kind: "file"; path: string; revision?: RepositoryRevision; repository: RepositoryFacts }
  /** The PR badge (step 3a-6): the pull request of `branch` in the repository `repositoryURL` (the chip's remote web URL) names. */
  | { kind: "pullRequest"; repositoryURL: string; branch: string; artifactURLs: string[] };

export type RepositoryQueryKind = RepositoryQuery["kind"];

export interface RepositoryErrorDocument {
  kind: RepositoryQueryKind;
  error: { code: RepositoryErrorCode; message?: string };
}

export interface RepositorySummaryDocument {
  kind: "summary";
  repositoryName: string;
  branchName: string;
  hasUncommittedChanges: boolean;
  insertions: number;
  deletions: number;
  aheadCount: number;
  behindCount: number;
  branchDiff?: { insertions: number; deletions: number };
  remoteWebURL?: string;
  branchWebURL?: string;
}

export interface RepositoryProbeDocument {
  kind: "probe";
  /** The Git top level, or the folder itself outside a repository. */
  root: string;
  isGitRepository: boolean;
  branchName?: string;
  /** `origin/HEAD` is shown as the branch it points at. */
  baseRef?: string;
  baseCommit?: string;
}

export interface RepositoryCommitsDocument {
  kind: "commits";
  commits: RepositoryCommit[];
}

export interface RepositoryCommitHashesDocument {
  kind: "commitHashes";
  hashes: string[];
}

export interface RepositoryBranchesDocument {
  kind: "branches";
  branches: RepositoryBranch[];
}

export interface RepositoryWorkingTreeSummaryDocument {
  kind: "workingTreeSummary";
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface RepositoryFilesDocument {
  kind: "files";
  paths: string[];
  isTruncated: boolean;
}

export type RepositoryFileDocument =
  | { kind: "file"; state: "text"; lines: string[]; isTruncated: boolean }
  | { kind: "file"; state: "binary" | "missing" | "unreadable" };

/**
 * The pull request the badge shows; absent when there is none (also when `gh` is missing, fails, or runs out of time). `rateLimited`
 * is set when `gh` failed because GitHub is limiting requests: the badge reads it as no pull request, the Host's read queue slows down.
 */
export interface RepositoryPullRequestDocument {
  kind: "pullRequest";
  pullRequest?: PullRequest;
  rateLimited?: true;
}

/** What a successful query answers. */
export type RepositoryAnswerDocument =
  | RepositorySummaryDocument
  | RepositoryProbeDocument
  | RepositoryDiffDocument
  | RepositoryCommitsDocument
  | RepositoryCommitHashesDocument
  | RepositoryBranchesDocument
  | RepositoryWorkingTreeSummaryDocument
  | RepositoryFilesDocument
  | RepositoryFileDocument
  | RepositoryPullRequestDocument;

export type RepositoryDocument = RepositoryAnswerDocument | RepositoryErrorDocument;

/** The part of `ProcessRunner` the service uses, so a test can stand in a stub. */
export interface RepositoryProcessRunner {
  run(request: ProcessRequest): Promise<ProcessResult>;
}

export interface RepositoryServiceDeps {
  runner: RepositoryProcessRunner;
  /** Cancels the query: running git processes end and the answer is `gitFailed`. */
  signal?: AbortSignal;
  /**
   * How many bytes of text a query may gather before it answers `resultTooLarge` (default: the document limit,
   * `MAX_DOCUMENT_BYTES`). The exact check on the serialized text stays; this one stops a query early. For tests.
   */
  maxDocumentBytes?: number;
  /** Reads an untracked file for a diff (default: `readUntrackedFile`). A test passes one that counts the files read. */
  readUntrackedFile?: (absolutePath: string) => Promise<UntrackedFileContent>;
}

/** A failure the service answers as an error document. */
export class RepositoryQueryError extends Error {
  constructor(
    readonly code: RepositoryErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "RepositoryQueryError";
  }
}
