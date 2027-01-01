import { isAsyncTracked } from "../domain/async-work-aggregate.js";
import type { PickyAgentSession } from "../protocol.js";
import { ControlFailure, type AsyncControlCoordinator } from "./async-control-coordinator.js";

/** What `picky pickle-archive` prints when a Pickle with async work running needs a choice the command did not make. */
export const ARCHIVE_MODE_REQUIRED_MESSAGE = "archive_mode_required (continue | stopThenArchive)";
/** The owner cannot prove it covers all of the Pickle's async work, so stopping it cannot be confirmed. */
export const ARCHIVE_UNSUPPORTED_MESSAGE = "async_control_unsupported";
/** A running Pickle advances its work revision while the command is in flight, so a stale reply is tried again with the same choice. */
const STALE_ARCHIVE_ATTEMPTS = 3;

type ArchiveMode = "continue" | "stopThenArchive";

export interface CliArchiveOwner {
  get(sessionId: string): PickyAgentSession | undefined;
  /** A child session held by the primary: no runtime of it exists here. */
  runsInChild(sessionId: string): boolean;
  asyncControls: Pick<AsyncControlCoordinator, "attachSettledOwner" | "context">;
  setSessionArchived(sessionId: string, archived: boolean, archiveMode: ArchiveMode | undefined, requestId: string): Promise<PickyAgentSession>;
}

/**
 * `picky pickle-archive` and `pickle-unarchive`, answered by the daemon that holds the Pickle. A tracked Pickle (one with async
 * work) needs the continue-or-stop choice the command may not have made, and the owner must cover all its work before it can stop
 * it. These are the rules the app applied before it asked the owner to archive, so the CLI sees the same refusals and texts.
 * An archive of a Pickle with no runtime owner, and every unarchive, need no choice: `setSessionArchived` decides.
 */
export async function archivePickleForCli(owner: CliArchiveOwner, sessionId: string, archived: boolean, mode: ArchiveMode | undefined, requestId: string): Promise<PickyAgentSession> {
  const session = owner.get(sessionId);
  // Already in the state asked for: nothing to do, and an archive must not move `archivedAt` (the retention clock) or ask for a choice.
  // A restore of a Pickle with no archive record is written down: the app may still list it as archived, as the phone then does,
  // and only an explicit `archived: false` tells it otherwise (`adoptArchive`). `picky pickle-unarchive` itself stops earlier,
  // because its list shows such a Pickle as active.
  if (session && session.archived === archived) return session;
  if (archived && session && isAsyncTracked(session)) await requireChoiceAndCoverage(owner, sessionId, mode);
  for (let attempt = 1; ; attempt += 1) {
    try {
      // A stale attempt is journaled under its request id, so the next one reads the owner's current revision under a new id.
      return await owner.setSessionArchived(sessionId, archived, mode, attempt === 1 ? requestId : `${requestId}:retry${attempt}`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Archive choice required")) throw new Error(ARCHIVE_MODE_REQUIRED_MESSAGE);
      if (mode !== undefined && error instanceof ControlFailure && error.outcome === "stale" && attempt < STALE_ARCHIVE_ATTEMPTS) continue;
      throw error;
    }
  }
}

/** A Pickle with a runtime owner needs the choice made, and its owner must cover all its async work before stopping can be confirmed. */
async function requireChoiceAndCoverage(owner: CliArchiveOwner, sessionId: string, mode: ArchiveMode | undefined): Promise<void> {
  if (!owner.runsInChild(sessionId)) await owner.asyncControls.attachSettledOwner(sessionId);
  const context = owner.asyncControls.context(sessionId);
  if (context.noRuntimeOwner) return;
  const covered = context.tracking === "ready" && context.expectedProviders.every((provider) => context.readyProviders.includes(provider));
  if (mode === undefined && context.requiresArchiveChoice) throw new Error(ARCHIVE_MODE_REQUIRED_MESSAGE);
  if (!covered && mode !== "continue") throw new Error(ARCHIVE_UNSUPPORTED_MESSAGE);
}
