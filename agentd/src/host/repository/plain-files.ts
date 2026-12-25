// The plain-file side of repository queries: untracked files, working-tree reads, and the walk of
// a folder that is not a repository. Ports Picky/Sessions/PickyGitRepositoryStatus.swift
// (`untrackedFileContent`, `textFileLineCount`) and Picky/HUD/Review/PickyReviewGitService.swift
// (`readFile`, `resolvedURL`, `isInside`, `listFolder`); that Swift code was deleted in step 3a-3c.

import type { Dirent } from "node:fs";
import { lstat, open, readdir, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { countTextLines, isBinaryContent } from "../../domain/repository/file-content.js";
import { isInside, resolveBelow, toForwardSlashes } from "../../platform/paths.js";
import { parsePlainFolderWalk, plainFolderWalkCommand } from "../../platform/plain-folder-walk.js";
import { REVIEW_TIMEOUT_MS } from "./process-runner.js";
import { RepositoryQueryError, type RepositoryServiceDeps } from "./repository-types.js";

/** Cap on how many bytes of an untracked file are read: the chip's 1 MiB. */
export const MAX_UNTRACKED_FILE_BYTES = 1024 * 1024;
/** Untracked files looked at per query. */
export const MAX_UNTRACKED_FILES = 500;
/** A working-tree or committed file is cut at this many bytes. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** A file at a commit over this size is not read at all. */
export const MAX_COMMITTED_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_LISTED_FILES = 50_000;
/** Untracked files read at once. */
export const FILE_READ_CONCURRENCY = 8;
const READ_CHUNK_BYTES = 64 * 1024;

/** Heavy folders skipped when a folder that is not a repository is listed. */
const SKIPPED_FOLDER_NAMES: ReadonlySet<string> = new Set(["node_modules", ".build", "build", "DerivedData", "Pods", ".git"]);

/** An untracked file as Git would add it. */
export type UntrackedFileContent =
  /** The first `MAX_UNTRACKED_FILE_BYTES`, or a symlink's target path (never followed). */
  | { kind: "text"; bytes: Uint8Array; isTruncated: boolean }
  | { kind: "binary" }
  | { kind: "unreadable" };

export async function readUntrackedFile(absolutePath: string): Promise<UntrackedFileContent> {
  try {
    const entry = await lstat(absolutePath);
    if (entry.isSymbolicLink()) {
      return { kind: "text", bytes: asGitReadsLink(await readlink(absolutePath, { encoding: "buffer" })), isTruncated: false };
    }
    // `git ls-files --others` names a folder holding its own repository (a nested checkout) as one entry with a trailing
    // slash. Swift's `FileHandle` refuses to read a folder, so the Mac lists it as unreadable, not as an empty file.
    if (entry.isDirectory()) return { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
  const read = await readPrefix(absolutePath, MAX_UNTRACKED_FILE_BYTES);
  if (read === undefined) return { kind: "unreadable" };
  if (isBinaryContent(read.bytes)) return { kind: "binary" };
  return { kind: "text", bytes: read.bytes, isTruncated: read.isTruncated };
}

/** Git stores a link's target with `/` on every platform. Latin-1 keeps each byte of the target, whatever its encoding. */
function asGitReadsLink(target: Buffer): Buffer {
  return Buffer.from(toForwardSlashes(target.toString("latin1")), "latin1");
}

/**
 * The first `limit` bytes of a file, and whether more followed. `undefined` when it cannot be
 * opened. A read that fails after the open (a directory) is an empty file, as in Swift.
 */
export async function readPrefix(absolutePath: string, limit: number): Promise<{ bytes: Uint8Array; isTruncated: boolean } | undefined> {
  let handle;
  try {
    handle = await open(absolutePath, "r");
  } catch {
    return undefined;
  }
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= limit) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, limit + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    const bytes = Buffer.concat(chunks, total);
    return total > limit ? { bytes: bytes.subarray(0, limit), isTruncated: true } : { bytes, isTruncated: false };
  } catch {
    return { bytes: new Uint8Array(0), isTruncated: false };
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * An untracked file by the path Git named it with, below `root`. Git for Windows walks into a junction, the folder link every user may
 * make there, and names the files of a folder that is somewhere else; they are `unreadable`, as they are for `readWorkingTreeFile`.
 * Elsewhere Git names the link itself.
 */
export async function readUntrackedFileBelow(root: string, relativePath: string, read = readUntrackedFile): Promise<UntrackedFileContent> {
  const absolutePath = path.join(root, relativePath);
  if (relativePath.includes("/") && !(await isInsideByRealPath(root, path.dirname(absolutePath)))) return { kind: "unreadable" };
  return read(absolutePath);
}

/** Lines in an untracked file as `git diff --numstat` counts them; `undefined` for a binary or unreadable file. */
export async function untrackedLineCount(root: string, relativePath: string): Promise<number | undefined> {
  const content = await readUntrackedFileBelow(root, relativePath);
  return content.kind === "text" ? countTextLines(content.bytes) : undefined;
}

/** Whether `folder` exists and is a folder, following a symlink (Swift `fileExists(atPath:isDirectory:)`). */
export async function isDirectory(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Runs `work` on every item, `limit` at a time, and returns the results in the items' order. When an item
 * fails, no further item is started and the first failure is thrown (items already running finish).
 */
export async function mapConcurrently<Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    for (;;) {
      // After one item failed the result is a rejection: do not start the items that are left.
      if (failed) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = await work(items[index] as Item, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * `relativePath` under `root` with `.` and `..` resolved, or `undefined` when the result is not
 * strictly inside `root` (Swift `resolvedURL`). The check is on the text of the path; a symlink on
 * the way is `isInsideByRealPath`'s job.
 */
export function resolveInsideRoot(root: string, relativePath: string): string | undefined {
  return resolveBelow(root, relativePath);
}

/** The same check for a path in a commit, where only `/` separates names and a `:` is an ordinary character on every platform. */
export function isInsideCommitTree(root: string, relativePath: string): boolean {
  return resolveBelow(root, relativePath, "linux") !== undefined;
}

/** Whether the existing path is inside `root` once every symlink is followed. */
export async function isInsideByRealPath(root: string, target: string): Promise<boolean> {
  try {
    const [realRoot, real] = await Promise.all([realpath(root), realpath(target)]);
    return isInside(realRoot, real);
  } catch {
    return false;
  }
}

export type WorkingTreeRead =
  | { state: "read"; bytes: Uint8Array; isTruncated: boolean }
  | { state: "missing" | "unreadable" };

/** Reads a working-tree file inside `root`; a path or symlink that leaves it is `unreadable`. */
export async function readWorkingTreeFile(root: string, relativePath: string): Promise<WorkingTreeRead> {
  const resolved = resolveInsideRoot(root, relativePath);
  if (resolved === undefined) return { state: "unreadable" };
  let entry;
  try {
    entry = await stat(resolved);
  } catch {
    return { state: "missing" };
  }
  // The name stays inside the root, but a symlink on the way may not.
  if (!(await isInsideByRealPath(root, resolved))) return { state: "unreadable" };
  if (entry.isDirectory()) return { state: "unreadable" };
  const read = await readPrefix(resolved, MAX_FILE_BYTES);
  if (read === undefined) return { state: "unreadable" };
  return { state: "read", bytes: read.bytes, isTruncated: read.isTruncated };
}

/**
 * The files of a folder that is not a repository: hidden entries and the heavy folders skipped at
 * any depth, a symlink to a folder listed as a file. Where the platform has a walker of its own
 * (macOS: hidden flag and packages, see `platform/plain-folder-walk.ts`) it walks; otherwise, or when
 * that walker cannot run, Node does, skipping dot names only.
 */
export async function listPlainFolder(root: string, deps: RepositoryServiceDeps): Promise<{ paths: string[]; isTruncated: boolean }> {
  const walked = await listWithPlatformWalker(root, deps);
  return walked ?? walkPlainFolder(root);
}

/**
 * `undefined` when this platform has no walker or it could not run (the caller falls back to the
 * Node walk). Like Swift's enumerator, an unreadable folder is skipped: `find` exits 1 with the
 * rest of its output. Like Swift too, a folder with more files than the listing keeps is cut at the
 * first `MAX_LISTED_FILES` in walk order: `find` is stopped right after it prints one more (a home
 * folder held 559,202 files, which took 23 s to print in full and 0.9 s up to the cut). The walk
 * order of an unchanged folder is the same every time, and the files printed after the cut before
 * `find` stopped are dropped, so a cut listing does not depend on when `find` was stopped.
 */
async function listWithPlatformWalker(root: string, deps: RepositoryServiceDeps): Promise<{ paths: string[]; isTruncated: boolean } | undefined> {
  const command = plainFolderWalkCommand([...SKIPPED_FOLDER_NAMES]);
  if (command === undefined) return undefined;
  if (deps.signal?.aborted) throw new RepositoryQueryError("gitFailed", "the query was cancelled");
  const result = await deps.runner.run({
    lane: "review",
    command: command.executable,
    args: command.args,
    cwd: root,
    timeoutMs: REVIEW_TIMEOUT_MS,
    maxStdoutRecords: { separator: 0, count: MAX_LISTED_FILES },
    ...(deps.signal ? { signal: deps.signal } : {}),
  });
  if (result.cancelled) throw new RepositoryQueryError("gitFailed", "the query was cancelled");
  if (result.timedOut) throw new RepositoryQueryError("gitFailed", `listing the folder timed out after ${REVIEW_TIMEOUT_MS / 1000}s`);
  if (result.spawnError !== undefined) return undefined;
  if (!result.outputTruncated && result.exitCode !== 0 && result.exitCode !== 1) return undefined;
  const walked = parsePlainFolderWalk(result.stdout);
  const isTruncated = result.outputTruncated || walked.length > MAX_LISTED_FILES;
  return { paths: sortBytewise(walked.slice(0, MAX_LISTED_FILES)), isTruncated };
}

export type ReadFolder = (folder: string) => Promise<Array<Pick<Dirent, "name" | "isDirectory">>>;
const readFolderEntries: ReadFolder = (folder) => readdir(folder, { withFileTypes: true });

/**
 * Entries are visited in byte order so a listing cut at `MAX_LISTED_FILES` keeps the same files
 * every time.
 */
export async function walkPlainFolder(root: string, readFolder: ReadFolder = readFolderEntries): Promise<{ paths: string[]; isTruncated: boolean }> {
  const paths: string[] = [];
  let isTruncated = false;

  const walk = async (folder: string, prefix: string): Promise<void> => {
    let entries: Awaited<ReturnType<ReadFolder>>;
    try {
      entries = await readFolder(folder);
    } catch {
      return;
    }
    entries.sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
    for (const entry of entries) {
      if (isTruncated) return;
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDER_NAMES.has(entry.name)) await walk(path.join(folder, entry.name), `${prefix}${entry.name}/`);
        continue;
      }
      if (paths.length >= MAX_LISTED_FILES) {
        isTruncated = true;
        return;
      }
      paths.push(`${prefix}${entry.name}`);
    }
  };

  await walk(root, "");
  return { paths, isTruncated };
}

/** Paths ordered by their UTF-8 bytes, an order no locale changes. */
export function sortBytewise(paths: readonly string[]): string[] {
  return [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}
