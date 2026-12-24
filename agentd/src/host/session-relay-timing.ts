import { processTiming } from "../platform/process-timing.js";
import { DEFAULT_LEND_TIMEOUT_MS } from "./lease-client.js";
import { DEFAULT_SHUTDOWN_KILL_GRACE_MS, DEFAULT_SPAWN_TIMEOUT_MS } from "./supervisor.js";
import type { BackoffOptions } from "./upstream-link.js";

/** How long a session relay (`session-relay.ts`) holds and waits. Tests shorten them; the Host uses the defaults. */
export interface RelayTiming {
  /** The upstream a command needs is between sockets while its daemon lives. */
  linkDownHoldMs: number;
  /**
   * A child for the command's session is still starting. It covers the whole handover: the primary's lend (bounded by
   * `DEFAULT_LEND_TIMEOUT_MS`) and the child's start (bounded by the supervisor's spawn deadline), plus a margin for the
   * child to report the session. The app's follow-up confirmation window is 45 s (30 s rejection window plus 15 s delivery
   * allowance, `PickyComposerSender`), so the hold ends before the app gives up on the message.
   */
  childStartingHoldMs: number;
  /** An upstream that has not completed a client's bootstrap by now no longer holds it up. */
  bootstrapTimeoutMs: number;
  /**
   * `bootstrapTimeoutMs` does not run while the Host is not reading its daemons for a slow client (`ClientPacing`): that wait is
   * the client's, not a daemon's. A client that stays slow this long since the bootstrap began gets the partial completion anyway.
   */
  bootstrapMaxMs: number;
  /**
   * The list of every Pickle waits at most this long for a view that is complete: no session mid-handover, every daemon
   * answering, the Host's own start-up reconciliation over. After it the list fails (retryable) instead of coming up short.
   */
  listConsistencyMs: number;
  /** How often a list that found the view incomplete looks again. */
  listRetryMs: number;
  /**
   * A child acked `commitRuntimeRelease` and exits by itself. The child's own shutdown after its ack is
   * bounded by its force-exit (`PARENT_EXIT_FORCE_SHUTDOWN_MS`, 2 s on a Mac), so a child still alive after this has
   * missed that bound: the Host sends SIGTERM.
   */
  releaseExitGraceMs: number;
  /** After that SIGTERM, the time before SIGKILL; the Host's own shutdown grace (`DEFAULT_SHUTDOWN_KILL_GRACE_MS`). */
  releaseKillGraceMs: number;
  backoff?: BackoffOptions;
}

export const DEFAULT_RELAY_TIMING: RelayTiming = {
  linkDownHoldMs: 10_000,
  childStartingHoldMs: DEFAULT_LEND_TIMEOUT_MS + DEFAULT_SPAWN_TIMEOUT_MS + 5_000,
  bootstrapTimeoutMs: 30_000,
  bootstrapMaxMs: 5 * 60_000,
  listConsistencyMs: 15_000,
  listRetryMs: 50,
  releaseExitGraceMs: processTiming().releaseExitGraceMs,
  releaseKillGraceMs: DEFAULT_SHUTDOWN_KILL_GRACE_MS,
};
