import type { ExternalPickleCompletionRequest } from "./pickle-completion-coordinator.js";
import type { PickyAgentSession, PickyContextPacket } from "../protocol.js";

/**
 * A request to create a Pickle in a child daemon of its own, made to the Host through `pickleCreation`
 * (docs/multi-platform-plan.md 6.7, step 2f). The primary resolves everything the Host cannot: the desktop context and the
 * folder. The notification defaults come from the primary's own core settings, so a caller does not pass them.
 */
export interface PickleCreationRequest {
  context: PickyContextPacket;
  /** Absent for an `empty` Pickle, which names itself. */
  title?: string;
  /** Absent for an `empty` Pickle: nothing is sent to it. */
  instructions?: string;
  /** Create a blank Pickle that waits for the user's first message instead of starting work. */
  empty?: true;
  cwd?: string;
  /** The dock group the Pickle joins, by name, created when no group has it (`picky pickle-create --group`, the main agent's `group`). The Host places it. */
  group?: string;
  /** When a client chose them for this Pickle; otherwise the primary reads the new-Pickle defaults from its core settings. */
  notifyMainOnCompletion?: boolean;
  notifyMacOSOnCompletion?: boolean;
}

/** What the Host answers: the Pickle it created, and the session as the child reported it when it reported one (a Pickle made from instructions). */
export interface PickleCreationResult {
  sessionId: string;
  title: string;
  cwd?: string;
  session?: PickyAgentSession;
}

export interface PickleCompletionDeliveryTarget {
  deliverMainAgentPickleCompletion(request: ExternalPickleCompletionRequest): Promise<void>;
}

/** Adapts the wire command to the completion coordinator without making the server own admission rules. */
export async function deliverPickleCompletion(
  target: PickleCompletionDeliveryTarget,
  command: ExternalPickleCompletionRequest,
): Promise<void> {
  await target.deliverMainAgentPickleCompletion(command);
}
