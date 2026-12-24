// The messages between the Host's main thread and its repository worker thread (docs/multi-platform-plan.md 7.2 decision 1,
// step 3a-3). Plain data only: the worker loads this module, so it imports no Host routing, relay, or server code.
//
// An answer is one JSON text the worker builds and keeps. The main thread gets it one part at a time: the worker sends part 0
// when the answer is ready and every later part when the main thread asks for it (`next`), which the main thread does after it
// handed the previous part to the client's socket. So the text exists once, in the worker, and the main thread holds one part.

import type { StartedBetween } from "../../platform/process-tree.js";
import type { RepositoryQuery } from "./repository-types.js";
import type { RepositoryRemoteAction } from "./repository-service.js";

/** The answer text is cut into parts of at most this many UTF-16 code units (the plan's 512 KiB). A part never splits a surrogate pair. */
export const ANSWER_PART_CHARS = 512 * 1024;

export type ToWorkerMessage =
  | { type: "query"; id: number; cwd: string; query: RepositoryQuery; fingerprintOnly: boolean }
  /** `git push` or `git pull`. It has no cancel: only `shutdown` ends it. */
  | { type: "remote"; id: number; cwd: string; action: RepositoryRemoteAction }
  /** The next part of an answer the worker already built. */
  | { type: "next"; id: number }
  /** Ends the query: its git processes are ended and nothing more is sent for it. */
  | { type: "cancel"; id: number }
  /** Ends every git process group, then answers `stopped`. */
  | { type: "shutdown" };

export interface AnswerStats {
  /** The answer text in UTF-8 bytes (0 for a fingerprint-only answer). */
  bytes: number;
  /** Milliseconds from the query reaching the worker to the answer being ready (git, parsing, serializing). */
  workerMs: number;
}

export type FromWorkerMessage =
  | { type: "part"; id: number; part: number; final: boolean; body: string; fingerprint?: string; stats?: AnswerStats }
  /** The end of a `remote` run (`exitCode` -1: git could not run, timed out, or was ended). */
  | { type: "remoteResult"; id: number; exitCode: number; output: string; durationMs: number }
  /** The query could not be answered at all (the service answers its own failures as documents, so this is a bug). */
  | { type: "failed"; id: number; message: string }
  /**
   * A git (or find) process group the worker started, and later its leader's exit. If the OS kills the worker, its
   * processes keep running, and only the main thread is left to end the groups that were started and not yet ended.
   */
  | { type: "processStarted"; pid: number; started: StartedBetween }
  | { type: "processEnded"; pid: number }
  | { type: "stopped" };
