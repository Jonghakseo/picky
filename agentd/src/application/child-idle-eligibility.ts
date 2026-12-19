import { existsSync } from "node:fs";
import { piSessionFilePathForSession } from "../domain/pi-session-files.js";
import type { PickyAgentSession } from "../protocol.js";

/**
 * What a child daemon must be able to tell about its own Pickle before it asks to release itself. Each reader is a narrow
 * method on the owner of that state, injected so the rule below stays one function (`idleReleaseBlocker`).
 */
export interface IdleReleaseFacts {
  session(): PickyAgentSession | undefined;
  /**
   * The async coordinator's reason: the Pickle is not async-tracked, a release was already committed, runtime teardown is
   * unfinished, a control operation is settling, the runtime is busy (streaming, compacting, SDK work, a plugin reload,
   * queued input, an input lease), or async work or a control operation is outstanding.
   */
  asyncBlocker(): string | undefined;
  /** A user operation runs, or a queue delivery is on its way into the runtime. */
  inputInFlight(): boolean;
  /** A terminal overlay is tailing the Pi session file. */
  terminalTailEnabled(): boolean;
  /** This Pickle's completion is on its way to the Host. */
  completionForwardInFlight(): boolean;
  /** A plugin or Pi authentication reload is running in this daemon. */
  reloadInFlight(): boolean;
  /** The Pi session file the next start resumes from exists on disk. */
  piSessionFileExists(): boolean;
}

/** The file the next start resumes from: the session's recorded Pi session file, present on disk. */
export function piSessionFileExists(session: PickyAgentSession | undefined): boolean {
  const path = session ? piSessionFilePathForSession(session) : undefined;
  return path !== undefined && existsSync(path);
}

/**
 * The first reason this Pickle's child must stay up, or undefined when it may ask the Host to release it. A session that is
 * working, waiting on a question, holding queued or scheduled input, or watched from a terminal is not quiet, whatever its
 * last activity was.
 */
export function idleReleaseBlocker(facts: IdleReleaseFacts): string | undefined {
  const session = facts.session();
  if (!session) return "the session is not loaded";
  const stored = storedStateBlocker(session);
  if (stored !== undefined) return stored;
  if (facts.terminalTailEnabled()) return "terminal tail enabled";
  if (facts.completionForwardInFlight()) return "completion forward in flight";
  if (facts.reloadInFlight()) return "reload in flight";
  if (facts.inputInFlight()) return "input in flight";
  const blocker = facts.asyncBlocker();
  if (blocker !== undefined) return blocker;
  // Last, because it reads the disk: a Pickle whose Pi session file is gone would come back blocked after its restart recovery,
  // without the user doing anything, so it stays up where it is. A missing working folder does not keep it up: the child that
  // wakes for the Pickle reaches the same state as after an app restart, refusing input with the recovery offered (`WorkingDirectoryRecovery`).
  if (!facts.piSessionFileExists()) return "its Pi session file is gone";
  return undefined;
}

/** What the session's own record says keeps it up: archived, working, waiting on a question, or holding queued, scheduled, or held input. */
function storedStateBlocker(session: PickyAgentSession): string | undefined {
  if (session.archived === true) return "archived";
  if (session.status === "running" || session.status === "queued") return `status ${session.status}`;
  if (session.pendingExtensionUiRequest) return "a question waits for an answer";
  if (session.queuedSteers?.length || session.queuedFollowUps?.length) return "queued input";
  if (session.scheduledMessages?.length) return "scheduled messages pending";
  // A held input keeps its sender's full context only in this process (`HeldInputCoordinator`).
  if (session.heldInputs?.length) return "held input waits for the user";
  return undefined;
}

/**
 * The first reason a Pickle child that no Host owns any more must stay up (`application/orphan-exit.ts`), or undefined when it may end.
 * The idle release's rule, less what only matters to a release the Host approves: whether the async coordinator tracks the Pickle (a
 * Pickle it does not track is idle when its stored state says so) and whether the Pi session file is still there (with no Host, nobody
 * starts this child again anyway), and whether it is archived. A working Pickle, a question, queued or scheduled input, and a completion on its way all keep it.
 */
export function orphanExitBlocker(facts: IdleReleaseFacts): string | undefined {
  // The rule runs only once the daemon serves, after its load: a child with no session by then (its Host died between starting it and
  // sending the creation, or its session file could not be read) has nothing to finish.
  if (facts.session() === undefined) return undefined;
  return idleReleaseBlocker({
    ...facts,
    // An archived Pickle's child is not at work: in the app's lifetime it ended with the app, so here it ends by this rule.
    session: () => {
      const session = facts.session();
      return session?.archived === true ? { ...session, archived: false } : session;
    },
    asyncBlocker: () => {
      const blocker = facts.asyncBlocker();
      return blocker === "not async-tracked" ? undefined : blocker;
    },
    piSessionFileExists: () => true,
  });
}
