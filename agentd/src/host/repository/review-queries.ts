// What the review window reads from a folder, ported from Picky/HUD/Review/PickyReviewGitService.swift
// (deleted in step 3a-3c; PickyReviewLoading.swift stays as the app's protocol): the repository probe, diffs by scope, commit and branch lists, the
// working-tree summary, file listings, and single-file reads. Every function takes the `GitContext`
// of one query and returns the README's answer document.

import path from "node:path";
import { applyDiffLimits, type RepositoryDiffLimits } from "../../domain/repository/diff-limits.js";
import { decodeUtf8Lossy, isBinaryContent, splitTextLines } from "../../domain/repository/file-content.js";
import {
  COMMIT_LOG_FORMAT,
  BRANCH_RECORD_FORMAT,
  EMPTY_TREE_HASH,
  isObjectHash,
  parseBranchRecords,
  parseCommitLog,
  parseHashLines,
  parseNullSeparatedPaths,
  parseNumstatWithFiles,
} from "../../domain/repository/git-output.js";
import {
  addedFileDiff,
  buildFileDiff,
  parseUnifiedDiff,
  type RepositoryDiffDocument,
  type RepositoryFileDiff,
} from "../../domain/repository/unified-diff.js";
import { normalizeFolder } from "../../platform/paths.js";
import { isCleanRevision, isSafeRevision, type GitContext } from "./git-context.js";
import { REVIEW_TIMEOUT_MS } from "./process-runner.js";
import {
  FILE_READ_CONCURRENCY,
  MAX_COMMITTED_FILE_BYTES,
  MAX_FILE_BYTES,
  MAX_LISTED_FILES,
  MAX_UNTRACKED_FILES,
  isDirectory,
  isInsideCommitTree,
  listPlainFolder,
  mapConcurrently,
  readWorkingTreeFile,
  resolveInsideRoot,
  sortBytewise,
} from "./plain-files.js";
import {
  RepositoryQueryError,
  type RepositoryBranchesDocument,
  type RepositoryCommitHashesDocument,
  type RepositoryCommitsDocument,
  type RepositoryDiffScope,
  type RepositoryFacts,
  type RepositoryFileDocument,
  type RepositoryFilesDocument,
  type RepositoryProbeDocument,
  type RepositoryRevision,
  type RepositoryWorkingTreeSummaryDocument,
} from "./repository-types.js";
import { branchBase, countUntrackedTextLines } from "./summary-query.js";

/** The commit list reaches this far back from `HEAD`. */
const MAX_LISTED_COMMITS = 100;
const MAX_LISTED_BRANCHES = 2_000;

export interface ReviewRepository {
  root: string;
  isGitRepository: boolean;
  branchName?: string;
  baseRef?: string;
  baseCommit?: string;
}

/** `undefined` when the folder does not exist. A folder that is not a repository answers with itself as the root. */
export async function probeRepository(git: GitContext, cwd: string): Promise<ReviewRepository | undefined> {
  const folder = cwd.trim();
  if (folder === "" || !(await isDirectory(folder))) return undefined;
  const printed = ((await git.output(["rev-parse", "--show-toplevel"], folder)) ?? "").trim();
  if (printed === "") return { root: folder, isGitRepository: false };
  // Git for Windows prints `C:/x`; clients compare the root with a session's folder, `C:\x`.
  const topLevel = normalizeFolder(printed);

  const [branch, shortHead, base] = await Promise.all([
    git.output(["branch", "--show-current"], topLevel),
    git.output(["rev-parse", "--short", "HEAD"], topLevel),
    // The merge-base lookup is the chip's helper (five seconds), run for the review window.
    branchBase(git, "review", topLevel),
  ]);
  const branchName = firstNonEmpty(branch?.trim(), shortHead?.trim());
  const baseRef = base ? await displayRef(git, base.ref, topLevel) : undefined;
  return {
    root: topLevel,
    isGitRepository: true,
    ...(branchName === undefined ? {} : { branchName }),
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(base === undefined ? {} : { baseCommit: base.commit }),
  };
}

/**
 * The repository a client names with its probe's facts: no git runs. The folder must exist (`folderMissing`, as for a probe), and
 * the revisions the facts carry reach git later, so a malformed one ends the query as `gitFailed` before any process starts.
 */
export async function namedRepository(cwd: string, facts: RepositoryFacts): Promise<ReviewRepository> {
  const folder = cwd.trim();
  if (folder === "" || !(await isDirectory(folder))) throw new RepositoryQueryError("folderMissing");
  if (facts.baseRef !== undefined) requireCleanRevision(facts.baseRef);
  if (facts.baseCommit !== undefined) {
    requireCleanRevision(facts.baseCommit);
    if (!isObjectHash(facts.baseCommit)) throw new RepositoryQueryError("gitFailed", `bad revision '${facts.baseCommit}'`);
  }
  return {
    root: folder,
    isGitRepository: facts.isGitRepository,
    ...(facts.baseRef === undefined ? {} : { baseRef: facts.baseRef }),
    ...(facts.baseCommit === undefined ? {} : { baseCommit: facts.baseCommit }),
  };
}

function requireCleanRevision(value: string): void {
  if (!isCleanRevision(value)) throw new RepositoryQueryError("gitFailed", `bad revision '${value}'`);
}

export function probeDocument(repository: ReviewRepository): RepositoryProbeDocument {
  return { kind: "probe", ...repository };
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined && value !== "");
}

/** `origin/HEAD` is a pointer; show the branch it points at. */
async function displayRef(git: GitContext, ref: string, cwd: string): Promise<string> {
  if (ref !== "origin/HEAD") return ref;
  const resolved = ((await git.output(["rev-parse", "--abbrev-ref", ref], cwd)) ?? "").trim();
  return resolved !== "" && resolved !== ref ? resolved : ref;
}

// MARK: - Diff

export async function loadDiff(
  git: GitContext,
  repository: ReviewRepository,
  scope: RepositoryDiffScope,
  limits?: RepositoryDiffLimits,
): Promise<RepositoryDiffDocument> {
  if (!repository.isGitRepository) throw new RepositoryQueryError("notGitRepository");
  const root = repository.root;
  // `target` undefined compares against the working tree.
  let base: string;
  let target: string | undefined;
  switch (scope.kind) {
    case "uncommitted":
      base = await headOrEmptyTree(git, root);
      break;
    case "branch":
      if (repository.baseCommit === undefined) throw new RepositoryQueryError("noBranchBase");
      base = repository.baseCommit;
      break;
    case "commit":
      // The first parent, so a merge shows what it brought in; a root commit starts from nothing.
      await requireCommit(git, scope.hash, root);
      base = await firstParent(git, scope.hash, root);
      target = scope.hash;
      break;
    case "range":
      await requireCommit(git, scope.from, root);
      if (scope.to !== undefined && !isSafeRevision(scope.to)) throw new RepositoryQueryError("gitFailed", `bad revision '${scope.to}'`);
      base = await firstParent(git, scope.from, root);
      target = scope.to;
      break;
  }

  const patchArguments = ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--find-renames", base, ...(target === undefined ? [] : [target]), "--"];
  const [patch, untracked] = await Promise.all([
    git.run(patchArguments, root),
    target === undefined ? untrackedPaths(git, root) : Promise.resolve([]),
  ]);
  git.budget.add(Buffer.byteLength(patch));
  const files = parseUnifiedDiff(patch);
  if (target === undefined) {
    const trackedPaths = new Set(files.map((file) => file.path));
    const extra = untracked.filter((candidate) => !trackedPaths.has(candidate));
    files.push(...(await mapConcurrently(extra, FILE_READ_CONCURRENCY, (candidate) => untrackedFileDiff(git, root, candidate))));
  }
  // `base` is a resolved hash, so comments on removed lines keep naming the commit they were written against.
  if (limits === undefined) return { kind: "diff", oldSideCommit: base, files };
  const limited = applyDiffLimits(files, limits);
  return { kind: "diff", oldSideCommit: base, files: limited.files, ...(limited.filesTruncated ? { filesTruncated: true } : {}) };
}

/**
 * `HEAD`'s commit, or git's empty tree while its branch has no commit yet. `rev-parse --quiet` fails the same way when git could not
 * read the reference, and a diff against the empty tree would then show every file as added, so a failure is looked into.
 */
async function headOrEmptyTree(git: GitContext, root: string): Promise<string> {
  const head = async (): Promise<string> => ((await git.output(["rev-parse", "--verify", "--quiet", "HEAD"], root)) ?? "").trim();
  const commit = await head();
  if (commit !== "") return commit;
  const branch = ((await git.output(["symbolic-ref", "--quiet", "HEAD"], root)) ?? "").trim();
  // git 2.43: 0 is there, 2 is not there, 1 is "could not look it up". An older git answers with its usage, 129.
  const { exitCode } = await git.execute("review", REVIEW_TIMEOUT_MS, root, ["show-ref", "--exists", branch === "" ? "HEAD" : branch]);
  if (exitCode !== 0 && exitCode !== 1) return EMPTY_TREE_HASH;
  // The reference is there after all, or could not be looked up.
  const again = await head();
  if (again === "") throw new RepositoryQueryError("gitFailed", "git could not read HEAD");
  return again;
}

/** A commit that left the repository must fail, not read as a root commit against the empty tree. */
async function requireCommit(git: GitContext, hash: string, root: string): Promise<void> {
  const resolved = isSafeRevision(hash) ? await git.output(["rev-parse", "--verify", "--quiet", `${hash}^{commit}`], root) : null;
  if (resolved === null) throw new RepositoryQueryError("gitFailed", `bad revision '${hash}'`);
}

/** The first parent, or git's empty tree for a root commit. */
async function firstParent(git: GitContext, hash: string, root: string): Promise<string> {
  return ((await git.output(["rev-parse", "--verify", "--quiet", `${hash}^`], root)) ?? "").trim() || EMPTY_TREE_HASH;
}

async function untrackedPaths(git: GitContext, root: string): Promise<string[]> {
  const raw = (await git.output(["ls-files", "--others", "--exclude-standard", "-z"], root)) ?? "";
  return parseNullSeparatedPaths(raw).slice(0, MAX_UNTRACKED_FILES);
}

async function untrackedFileDiff(git: GitContext, root: string, relativePath: string): Promise<RepositoryFileDiff> {
  git.throwIfCancelled();
  // Past the limit the answer is already lost: do not read the rest of the files.
  git.budget.assertRoom();
  const content = await git.readUntracked(path.join(root, relativePath));
  git.budget.add(Buffer.byteLength(relativePath) + (content.kind === "text" ? content.bytes.length : 0));
  switch (content.kind) {
    case "unreadable":
      return buildFileDiff({ path: relativePath, status: "added", isUnreadable: true, hunks: [] });
    case "binary":
      return buildFileDiff({ path: relativePath, status: "added", isBinary: true, hunks: [] });
    case "text":
      return addedFileDiff(relativePath, decodeUtf8Lossy(content.bytes), content.isTruncated);
  }
}

// MARK: - Commits and branches

/**
 * The most recent commits on the first-parent chain of `HEAD`, or of the local `branch`, newest
 * first, with their `--numstat` totals. Following first parents only keeps every run of rows
 * contiguous, so a run's diff (`from^..to`) is exactly its rows. Commits the branch base already
 * has are marked so the timeline can tell new work from history.
 */
export async function listCommits(git: GitContext, repository: ReviewRepository, branch?: string): Promise<RepositoryCommitsDocument> {
  if (!repository.isGitRepository) throw new RepositoryQueryError("notGitRepository");
  if (branch !== undefined) requireCleanRevision(branch);
  const root = repository.root;
  const tip = branch === undefined ? "HEAD" : `refs/heads/${branch}`;
  if ((await git.output(["rev-parse", "--verify", "--quiet", tip], root)) === null) return { kind: "commits", commits: [] };
  const raw = await git.run(
    ["log", "--first-parent", "--diff-merges=first-parent", `--max-count=${MAX_LISTED_COMMITS}`, "--no-color", "--numstat", `--format=${COMMIT_LOG_FORMAT}`, tip, "--"],
    root,
  );
  // The current branch is measured from the chip's merge-base; another branch from the base ref itself, which is what it forked from.
  const exclusion = branch === undefined ? repository.baseCommit : repository.baseRef;
  let newOnBranch: Set<string> | undefined;
  if (exclusion !== undefined) {
    const ahead = (await git.output(["rev-list", `--max-count=${MAX_LISTED_COMMITS}`, `${exclusion}..${tip}`, "--"], root)) ?? "";
    newOnBranch = new Set(parseHashLines(ahead));
  }
  return { kind: "commits", commits: parseCommitLog(raw, newOnBranch) };
}

/** Only the hashes `listCommits` would list, without the `--numstat` cost. */
export async function listCommitHashes(git: GitContext, repository: ReviewRepository, branch?: string): Promise<RepositoryCommitHashesDocument> {
  if (!repository.isGitRepository) throw new RepositoryQueryError("notGitRepository");
  if (branch !== undefined) requireCleanRevision(branch);
  const root = repository.root;
  const tip = branch === undefined ? "HEAD" : `refs/heads/${branch}`;
  if ((await git.output(["rev-parse", "--verify", "--quiet", tip], root)) === null) return { kind: "commitHashes", hashes: [] };
  const raw = await git.run(["log", "--first-parent", `--max-count=${MAX_LISTED_COMMITS}`, "--no-color", "--format=%H", tip, "--"], root);
  return { kind: "commitHashes", hashes: parseHashLines(raw) };
}

/** Local branches, most recently committed first. Outside a repository: none. */
export async function listBranches(git: GitContext, repository: ReviewRepository): Promise<RepositoryBranchesDocument> {
  if (!repository.isGitRepository) return { kind: "branches", branches: [] };
  const raw =
    (await git.output(
      ["for-each-ref", "--sort=-committerdate", `--count=${MAX_LISTED_BRANCHES}`, `--format=${BRANCH_RECORD_FORMAT}`, "refs/heads"],
      repository.root,
    )) ?? "";
  const branches = parseBranchRecords(raw).map((branch) =>
    branch.worktreePath === undefined ? branch : { ...branch, worktreePath: normalizeFolder(branch.worktreePath) },
  );
  return { kind: "branches", branches };
}

/** The working tree against `HEAD`, untracked files counted as the HUD chip counts them. */
export async function workingTreeSummary(git: GitContext, repository: ReviewRepository): Promise<RepositoryWorkingTreeSummaryDocument> {
  if (!repository.isGitRepository) throw new RepositoryQueryError("notGitRepository");
  const root = repository.root;
  const base = await headOrEmptyTree(git, root);
  const [numstat, untracked] = await Promise.all([git.output(["diff", "--numstat", base, "--"], root), untrackedPaths(git, root)]);
  if (numstat === null) throw new RepositoryQueryError("gitFailed", "git diff --numstat failed");
  const tracked = parseNumstatWithFiles(numstat);
  const untrackedLines = untracked.length === 0 ? 0 : await countUntrackedTextLines(git, "review", root);
  return {
    kind: "workingTreeSummary",
    filesChanged: tracked.files + untracked.length,
    additions: tracked.additions + untrackedLines,
    deletions: tracked.deletions,
  };
}

// MARK: - Files

export async function listFiles(git: GitContext, repository: ReviewRepository, revision?: RepositoryRevision): Promise<RepositoryFilesDocument> {
  const root = repository.root;
  if (repository.isGitRepository && revision) {
    const raw = isSafeRevision(revision.hash)
      ? ((await git.output(["-c", "core.quotePath=false", "ls-tree", "-r", "-z", "--name-only", revision.hash], root)) ?? "")
      : "";
    const paths = parseNullSeparatedPaths(raw);
    return filesDocument(git, paths.slice(0, MAX_LISTED_FILES), paths.length > MAX_LISTED_FILES);
  }
  if (repository.isGitRepository) {
    const raw = (await git.output(["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], root)) ?? "";
    const paths = [...new Set(parseNullSeparatedPaths(raw))];
    return filesDocument(git, paths.slice(0, MAX_LISTED_FILES), paths.length > MAX_LISTED_FILES);
  }
  const listing = await listPlainFolder(root, git.deps);
  return filesDocument(git, sortBytewise(listing.paths), listing.isTruncated);
}

function filesDocument(git: GitContext, paths: string[], isTruncated: boolean): RepositoryFilesDocument {
  git.budget.add(paths.reduce((total, entry) => total + Buffer.byteLength(entry), 0));
  return { kind: "files", paths, isTruncated };
}

/** Reads a file under the repository root, from the working tree or as it was in a commit. Paths that escape the root are refused. */
export async function readRepositoryFile(
  git: GitContext,
  repository: ReviewRepository,
  relativePath: string,
  revision?: RepositoryRevision,
): Promise<RepositoryFileDocument> {
  const root = repository.root;
  const isInside = revision ? isInsideCommitTree(root, relativePath) : resolveInsideRoot(root, relativePath) !== undefined;
  if (!isInside) return { kind: "file", state: "unreadable" };
  if (revision) return readCommittedFile(git, root, revision.hash, relativePath);
  const read = await readWorkingTreeFile(root, relativePath);
  if (read.state !== "read") return { kind: "file", state: read.state };
  return textDocument(git, read.bytes, read.isTruncated);
}

async function readCommittedFile(git: GitContext, root: string, hash: string, relativePath: string): Promise<RepositoryFileDocument> {
  if (!isSafeRevision(hash)) return { kind: "file", state: "missing" };
  const object = `${hash}:${relativePath}`;
  if (((await git.output(["cat-file", "-t", object], root)) ?? "").trim() !== "blob") return { kind: "file", state: "missing" };
  const sizeText = ((await git.output(["cat-file", "-s", object], root)) ?? "").trim();
  const size = /^[+-]?\d+$/.test(sizeText) ? Number(sizeText) : undefined;
  if (size === undefined || size > MAX_COMMITTED_FILE_BYTES) return { kind: "file", state: "unreadable" };
  const data = await git.outputBytes(["cat-file", "blob", object], root);
  if (data === null) return { kind: "file", state: "unreadable" };
  return textDocument(git, data.subarray(0, MAX_FILE_BYTES), data.length > MAX_FILE_BYTES);
}

function textDocument(git: GitContext, bytes: Uint8Array, isTruncated: boolean): RepositoryFileDocument {
  if (isBinaryContent(bytes)) return { kind: "file", state: "binary" };
  git.budget.add(bytes.length);
  return { kind: "file", state: "text", lines: splitTextLines(decodeUtf8Lossy(bytes)), isTruncated };
}
