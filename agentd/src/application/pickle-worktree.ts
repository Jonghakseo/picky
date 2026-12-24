import { mkdir, readdir, rmdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { runGitCommand } from "../platform/git-command.js";
import { removeHeldFolder } from "../platform/held-folder.js";
import { normalizeFolder, safeFileName } from "../platform/paths.js";

/**
 * Creates the git worktree a new Pickle starts in, and removes it again when the Pickle could not
 * be created. Used by `picky pickle-create --worktree` and the main agent's `pickle_delegation`.
 *
 * Only plain git runs here (no user shell helpers). The layout matches the folders users already
 * keep by hand: `~/.worktrees/<repository name>/<last segment of the branch>`.
 */

export interface PickleWorktreeRequest {
  /** Absolute path of the repository, or of any worktree of it. */
  repo: string;
  /** New branch name. Defaults to a slug of `title`. */
  branch?: string;
  /** Start point. Defaults to origin's default branch, then the repository's HEAD. */
  base?: string;
  /** Pickle title, used for the default branch name. */
  title?: string;
}

export interface PickleWorktree {
  /** The main checkout of the repository. */
  repoRoot: string;
  path: string;
  branch: string;
  /** The ref the branch was created from, as passed to git. */
  baseRef: string;
  /** Notes worth showing the user, such as a fetch that failed and fell back to the local ref. */
  warnings: string[];
}

export type PickleWorktreeErrorCode =
  | "not_a_repository"
  | "invalid_branch"
  | "branch_exists"
  | "path_exists"
  | "base_not_found"
  | "git_failed";

export class PickleWorktreeError extends Error {
  constructor(readonly code: PickleWorktreeErrorCode, message: string) {
    super(message);
    this.name = "PickleWorktreeError";
  }
}

export interface PickleWorktreeOptions {
  /** Folder that holds one folder per repository. Defaults to `~/.worktrees`. */
  worktreesRoot?: string;
  /** Milliseconds to wait for `git fetch` before using the local ref. */
  fetchTimeoutMs?: number;
  now?: () => Date;
}

const FETCH_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 60_000;
const SLUG_MAX = 48;

function defaultWorktreesRoot(): string {
  return path.join(homedir(), ".worktrees");
}

/** ASCII branch slug from a title; titles without Latin letters or digits get a timestamped name. */
export function pickleWorktreeSlug(title: string | undefined, now: Date = new Date()): string {
  const slug = (title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
  if (slug) return slug;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `pickle-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

const RANDOM_ADJECTIVES = ["amber", "bold", "brisk", "calm", "clever", "cosmic", "crisp", "dapper", "eager", "fuzzy", "gentle", "golden", "happy", "jolly", "keen", "lively", "lucky", "mellow", "merry", "nimble", "plucky", "quiet", "rapid", "sunny", "swift", "tidy", "vivid", "witty", "zesty", "brave"];
const RANDOM_NOUNS = ["badger", "beacon", "comet", "cricket", "dolphin", "ember", "falcon", "fern", "finch", "gecko", "harbor", "heron", "koala", "lantern", "maple", "meadow", "otter", "panda", "pebble", "pepper", "pickle", "puffin", "quokka", "raven", "river", "sparrow", "tiger", "walnut", "willow", "yak"];
const RANDOM_NAME_ATTEMPTS = 5;

/** `brave-otter`: the name of a worktree and branch nobody named. `random` returns a number in [0, 1). */
export function randomPickleWorktreeName(random: () => number = Math.random): string {
  const pick = (words: string[]) => words[Math.min(Math.floor(random() * words.length), words.length - 1)]!;
  return `${pick(RANDOM_ADJECTIVES)}-${pick(RANDOM_NOUNS)}`;
}

/**
 * A worktree on a new branch with a random name, for a Pickle the user starts without naming anything (the dock's
 * "start in a new worktree"). A name whose branch or folder is taken is drawn again; after a few draws the name gets digits.
 */
export async function createRandomlyNamedPickleWorktree(
  repo: string,
  options: PickleWorktreeOptions & { random?: () => number } = {},
): Promise<PickleWorktree> {
  const random = options.random ?? Math.random;
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt >= RANDOM_NAME_ATTEMPTS;
    const name = randomPickleWorktreeName(random);
    const branch = last ? `${name}-${String(Math.floor(random() * 9000) + 1000)}` : name;
    try {
      return await createPickleWorktree({ repo, branch }, options);
    } catch (error) {
      const taken = error instanceof PickleWorktreeError && (error.code === "branch_exists" || error.code === "path_exists");
      if (!taken || last) throw error;
    }
  }
}

/** `~/.worktrees/<repository name>/<last branch segment>`. */
function pickleWorktreePath(worktreesRoot: string, repoRoot: string, branch: string): string {
  const leaf = branch.split("/").filter(Boolean).at(-1) ?? branch;
  return path.join(worktreesRoot, path.basename(repoRoot), safeFileName(leaf));
}

export async function createPickleWorktree(request: PickleWorktreeRequest, options: PickleWorktreeOptions = {}): Promise<PickleWorktree> {
  const repoRoot = await mainRepositoryRoot(request.repo);
  const branch = request.branch?.trim() || pickleWorktreeSlug(request.title, options.now?.() ?? new Date());
  const checked = await git(repoRoot, ["check-ref-format", "--branch", branch]).catch(() => undefined);
  if (checked === undefined || branch.startsWith("-")) throw new PickleWorktreeError("invalid_branch", `Not a valid branch name: ${branch}`);
  if (await refExists(repoRoot, `refs/heads/${branch}`)) {
    throw new PickleWorktreeError("branch_exists", `Branch ${branch} already exists in ${repoRoot}. Pass a different branch name.`);
  }
  const worktreePath = pickleWorktreePath(options.worktreesRoot ?? defaultWorktreesRoot(), repoRoot, branch);
  if (await pathExists(worktreePath)) {
    throw new PickleWorktreeError("path_exists", `Worktree folder already exists: ${worktreePath}. Pass a different branch name, or remove the folder if it is left over (another repository with the same folder name also uses it).`);
  }

  const warnings: string[] = [];
  const baseRef = await resolveStartPoint(repoRoot, request.base?.trim() || undefined, warnings, options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS);
  await mkdir(path.dirname(worktreePath), { recursive: true });
  try {
    await git(repoRoot, ["worktree", "add", "--no-track", "-b", branch, worktreePath, baseRef]);
  } catch (error) {
    await removeEmptyFolder(path.dirname(worktreePath));
    throw new PickleWorktreeError("git_failed", `git worktree add failed: ${gitMessage(error)}`);
  }
  return { repoRoot, path: worktreePath, branch, baseRef, warnings };
}

/**
 * A worktree an earlier attempt kept: it must still exist at `path`, belong to the repository, and have
 * `branch` checked out. Returns undefined otherwise, so the caller makes a fresh one.
 */
export async function findPickleWorktree(args: { repoRoot: string; path: string; branch: string }): Promise<PickleWorktree | undefined> {
  if (!path.isAbsolute(args.path) || !(await pathExists(args.path))) return undefined;
  try {
    const root = await mainRepositoryRoot(args.path);
    const checkedOut = (await git(args.path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    if (root !== args.repoRoot || checkedOut !== args.branch) return undefined;
  } catch {
    return undefined;
  }
  return { repoRoot: args.repoRoot, path: args.path, branch: args.branch, baseRef: args.branch, warnings: [] };
}

/**
 * Undoes `createPickleWorktree`: removes the folder (even with changes in it) and deletes the branch.
 * Only call it for a worktree this process just created and nothing has used yet.
 */
export async function removePickleWorktree(worktree: Pick<PickleWorktree, "repoRoot" | "path" | "branch">): Promise<void> {
  const problems: string[] = [];
  await git(worktree.repoRoot, ["worktree", "remove", "--force", worktree.path]).catch(async (error) => {
    // Git tries once and then forgets the worktree, while a Pickle that just ended can still hold the folder on Windows.
    if (await removeHeldFolder(worktree.path)) await git(worktree.repoRoot, ["worktree", "prune"]).catch((pruneError) => problems.push(gitMessage(pruneError)));
    else problems.push(gitMessage(error));
  });
  await git(worktree.repoRoot, ["branch", "-D", worktree.branch]).catch((error) => problems.push(gitMessage(error)));
  await removeEmptyFolder(path.dirname(worktree.path));
  if (problems.length > 0) throw new PickleWorktreeError("git_failed", `Could not fully remove worktree ${worktree.path}: ${problems.join("; ")}`);
}

/** The main checkout, so a worktree passed as the repository still files the new one under its name. */
async function mainRepositoryRoot(repo: string): Promise<string> {
  if (!path.isAbsolute(repo)) throw new PickleWorktreeError("not_a_repository", `Repository path must be absolute: ${repo}`);
  let topLevel: string;
  let commonDir: string;
  try {
    topLevel = (await git(repo, ["rev-parse", "--show-toplevel"])).trim();
    commonDir = (await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
  } catch {
    throw new PickleWorktreeError("not_a_repository", `Not a git repository: ${repo}`);
  }
  // Git for Windows prints `C:/x`; everything else here spells that folder `C:\x`.
  return normalizeFolder(path.basename(commonDir) === ".git" ? path.dirname(commonDir) : topLevel);
}

/**
 * An explicit base is used as git resolves it; when it only exists on origin, it is fetched first.
 * Without a base, origin's default branch is fetched and used, then the repository's HEAD.
 */
async function resolveStartPoint(repoRoot: string, base: string | undefined, warnings: string[], fetchTimeoutMs: number): Promise<string> {
  const hasOrigin = await git(repoRoot, ["remote", "get-url", "origin"]).then(() => true, () => false);
  if (base) {
    const remoteBranch = base.startsWith("origin/") ? base.slice("origin/".length) : undefined;
    if (remoteBranch && hasOrigin) await fetch(repoRoot, remoteBranch, warnings, fetchTimeoutMs);
    if (await isCommit(repoRoot, base)) return base;
    if (hasOrigin && !remoteBranch) {
      await fetch(repoRoot, base, warnings, fetchTimeoutMs);
      if (await isCommit(repoRoot, `origin/${base}`)) return `origin/${base}`;
    }
    throw new PickleWorktreeError("base_not_found", `Base ref not found: ${base}`);
  }
  if (hasOrigin) {
    const head = await git(repoRoot, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).then((value) => value.trim(), () => "");
    const defaultBranch = head.startsWith("refs/remotes/origin/") ? head.slice("refs/remotes/origin/".length) : "";
    if (defaultBranch) {
      await fetch(repoRoot, defaultBranch, warnings, fetchTimeoutMs);
      if (await isCommit(repoRoot, `origin/${defaultBranch}`)) return `origin/${defaultBranch}`;
      warnings.push(`origin/${defaultBranch} was not found, so HEAD was used.`);
    } else {
      warnings.push("origin's default branch is unknown (refs/remotes/origin/HEAD is not set), so HEAD was used.");
    }
  }
  if (await isCommit(repoRoot, "HEAD")) return "HEAD";
  throw new PickleWorktreeError("base_not_found", `The repository has no commit to start from: ${repoRoot}`);
}

async function fetch(repoRoot: string, branch: string, warnings: string[], timeoutMs: number): Promise<void> {
  try {
    await git(repoRoot, ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], timeoutMs);
  } catch (error) {
    warnings.push(`git fetch origin ${branch} failed, so the local ref was used: ${gitMessage(error)}`);
  }
}

async function isCommit(repoRoot: string, ref: string): Promise<boolean> {
  return git(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then(() => true, () => false);
}

async function refExists(repoRoot: string, ref: string): Promise<boolean> {
  return git(repoRoot, ["show-ref", "--verify", "--quiet", ref]).then(() => true, () => false);
}

async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(() => true, () => false);
}

async function removeEmptyFolder(folder: string): Promise<void> {
  try {
    if ((await readdir(folder)).length === 0) await rmdir(folder);
  } catch {
    // Missing or not empty: leave it.
  }
}

function gitMessage(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr;
  const text = typeof stderr === "string" && stderr.trim() ? stderr.trim() : error instanceof Error ? error.message : String(error);
  return text.split("\n").slice(-3).join(" ").slice(0, 500);
}

function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    runGitCommand(["-C", cwd, ...args], {
      timeoutMs: timeout,
      maxBuffer: 1024 * 1024,
      // Never wait on a credential prompt nobody can answer.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" },
    }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolve(stdout);
    });
  });
}
