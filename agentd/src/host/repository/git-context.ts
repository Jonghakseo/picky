// Runs git for one repository query and turns what the process runner reports into the three
// shapes the Mac's Swift helpers gave (Picky/Sessions/PickyGitRepositoryStatus.swift `git()` and
// Picky/HUD/Review/PickyReviewGitService.swift `output`, `run`, `runData`; deleted in step 3a-3c).
//
// A nonzero exit is the soft failure Swift handles: `null` from `background` and `output`, a
// `gitFailed` from `run`. A timeout, a cancellation, a process that cannot start, or output the
// runner cut at its byte cap is different. Swift turned those into the same nil or empty value and
// answered from what was left. A document built that way would be partial and would still carry a
// fingerprint, so here they end the whole query with an error document instead.

import { decodeUtf8Lossy } from "../../domain/repository/file-content.js";
import {
  REVIEW_TIMEOUT_MS,
  SUMMARY_TIMEOUT_MS,
  type ProcessLane,
  type ProcessRequest,
  type ProcessResult,
} from "./process-runner.js";
import { readUntrackedFileBelow, type UntrackedFileContent } from "./plain-files.js";
import { MAX_DOCUMENT_BYTES } from "./repository-document.js";
import { RepositoryQueryError, type RepositoryServiceDeps } from "./repository-types.js";

export interface GitOutcome {
  /** -1 when a signal ended the process. */
  exitCode: number;
  stdout: Uint8Array;
  stderr: string;
}

/**
 * The text a query has gathered for its answer. The document limit is checked exactly on the serialized
 * text, but by then everything is in memory: 500 untracked files of 1 MiB on top of a 64 MiB patch can
 * fill the worker's heap first, and the client would get `repositoryUnavailable` instead of
 * `resultTooLarge`. So the query counts what it adds (patch text, file text, paths) and stops as soon as
 * the total passes the limit. The count is of raw text, so it is never above the serialized size.
 */
export class SizeBudget {
  private used = 0;

  constructor(private readonly limit: number) {}

  add(bytes: number): void {
    this.used += bytes;
    this.assertRoom();
  }

  /** Throws `resultTooLarge` once the total has passed the limit; called before more text is read. */
  assertRoom(): void {
    if (this.used > this.limit) {
      throw new RepositoryQueryError("resultTooLarge", `the answer grew past the ${this.limit} byte limit (${this.used} bytes so far)`);
    }
  }
}

export class GitContext {
  readonly budget: SizeBudget;

  constructor(readonly deps: RepositoryServiceDeps) {
    this.budget = new SizeBudget(deps.maxDocumentBytes ?? MAX_DOCUMENT_BYTES);
  }

  /** An untracked file as a diff shows it (`deps.readUntrackedFile` stands in for tests). */
  readUntracked(root: string, relativePath: string): Promise<UntrackedFileContent> {
    return readUntrackedFileBelow(root, relativePath, this.deps.readUntrackedFile);
  }

  /** Ends the query when it was cancelled; the file loops call it between files. */
  throwIfCancelled(): void {
    if (this.deps.signal?.aborted) throw new RepositoryQueryError("gitFailed", "the query was cancelled");
  }

  async execute(lane: ProcessLane, timeoutMs: number, cwd: string, args: readonly string[]): Promise<GitOutcome> {
    this.throwIfCancelled();
    const request: ProcessRequest = {
      lane,
      command: "git",
      args,
      cwd,
      timeoutMs,
      ...(this.deps.signal ? { signal: this.deps.signal } : {}),
    };
    const result = await this.deps.runner.run(request);
    throwForAbnormalEnd(result, args, timeoutMs);
    return { exitCode: result.exitCode ?? -1, stdout: result.stdout, stderr: result.stderr };
  }

  /**
   * Swift's chip helper `git(_:cwd:allowsFailure:)`: five seconds, stdout as strict UTF-8 (bytes that
   * are not UTF-8 read as empty). `null` for a nonzero exit unless `allowsFailure`. The chip runs it
   * in the `summary` lane; the review probe's merge-base and untracked counting run it in `review`.
   */
  async background(lane: ProcessLane, args: readonly string[], cwd: string, allowsFailure = false): Promise<string | null> {
    const outcome = await this.execute(lane, SUMMARY_TIMEOUT_MS, cwd, args);
    if (outcome.exitCode !== 0 && !allowsFailure) return null;
    return decodeUtf8Strict(outcome.stdout);
  }

  /** Swift's review `output`: thirty seconds, stdout with U+FFFD for bad bytes, `null` for a nonzero exit. */
  async output(args: readonly string[], cwd: string): Promise<string | null> {
    const outcome = await this.execute("review", REVIEW_TIMEOUT_MS, cwd, args);
    return outcome.exitCode === 0 ? decodeUtf8Lossy(outcome.stdout) : null;
  }

  /** Swift's review `run`: a nonzero exit is `gitFailed` with git's own message. */
  async run(args: readonly string[], cwd: string): Promise<string> {
    return decodeUtf8Lossy(await this.runBytes(args, cwd));
  }

  async runBytes(args: readonly string[], cwd: string): Promise<Uint8Array> {
    const outcome = await this.execute("review", REVIEW_TIMEOUT_MS, cwd, args);
    if (outcome.exitCode !== 0) {
      const message = outcome.stderr.trim();
      throw new RepositoryQueryError("gitFailed", message === "" ? `git exited with ${outcome.exitCode}` : message);
    }
    return outcome.stdout;
  }

  /** `runBytes` as Swift's `try? runData`: a nonzero exit is `null`. */
  async outputBytes(args: readonly string[], cwd: string): Promise<Uint8Array | null> {
    const outcome = await this.execute("review", REVIEW_TIMEOUT_MS, cwd, args);
    return outcome.exitCode === 0 ? outcome.stdout : null;
  }
}

function throwForAbnormalEnd(result: ProcessResult, args: readonly string[], timeoutMs: number): void {
  const command = `git ${args.join(" ")}`;
  if (result.cancelled) throw new RepositoryQueryError("gitFailed", "the query was cancelled");
  if (result.timedOut) throw new RepositoryQueryError("gitFailed", `${command} timed out after ${timeoutMs / 1000}s`);
  if (result.spawnError !== undefined) throw new RepositoryQueryError("gitFailed", result.spawnError);
  if (result.outputTruncated) throw new RepositoryQueryError("resultTooLarge", `${command} printed more than the output cap`);
}

/** `String(data:encoding:.utf8) ?? ""`: invalid UTF-8 is an empty string, not a partly decoded one. */
export function decodeUtf8Strict(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return "";
  }
}

/**
 * A revision or branch the user types must not read as a git option (`--output=file` on a diff
 * would write a file). Real hashes, refs, and branch names never start with a dash.
 */
export function isSafeRevision(value: string): boolean {
  return value !== "" && !value.startsWith("-");
}

/**
 * A ref or branch name a client sends back (the probe's base, a branch to list). Stricter than `isSafeRevision`: it also
 * refuses `..` (it would turn `a..b` into a range of the client's choosing), whitespace, and control characters, none of
 * which a ref name holds.
 */
export function isCleanRevision(value: string): boolean {
  return isSafeRevision(value) && !value.includes("..") && !/[\s\u0000-\u001f\u007f]/u.test(value);
}
