import type { z } from "zod";
import type { CommandEnvelopeSchema } from "../protocol.js";

/**
 * Where the Host's session endpoint sends a command from a client (docs/multi-platform-plan.md 6.3).
 * A command with a top-level `sessionId` normally acts on that session, so it goes to the daemon
 * that owns it (the child the supervisor holds, otherwise the primary). Some name a session but
 * are handled by primary-wide state, and must reach the primary whoever owns the session.
 */
export type CommandRoute = { to: "owner" } | { to: "primary"; reason: string };

type Command = z.infer<typeof CommandEnvelopeSchema>;
type WithSessionId<C> = C extends unknown ? ("sessionId" extends keyof C ? C : never) : never;

/** Every command type whose schema has a top-level `sessionId` (required or optional). */
export type SessionCommandType = WithSessionId<Command>["type"];

const owner: CommandRoute = { to: "owner" };
const primary = (reason: string): CommandRoute => ({ to: "primary", reason });

/**
 * The routing of every command that has a `sessionId`. It is exhaustive on purpose: the type
 * rejects a missing entry at compile time, and `command-routing.test.ts` walks the zod schema, so a
 * new command cannot be misrouted by default. A command without a `sessionId` always goes to the
 * primary (or, for the two in `FANOUT_COMMAND_TYPES`, to every daemon).
 */
export const SESSION_COMMAND_ROUTES: Record<SessionCommandType, CommandRoute> = {
  // The owning daemon hosts the session and holds its runtime, queue, drafts, and stored state.
  getAsyncControlContext: owner,
  createEmptyPickleSession: owner,
  duplicatePickleSession: owner,
  recoverWorkingDirectory: owner,
  renameSession: owner,
  setNotifyMainOnCompletion: owner,
  setNotifyMacOSOnCompletion: owner,
  markSessionRead: owner,
  setSessionArchived: owner,
  deleteSession: owner,
  cycleSessionThinkingLevel: owner,
  listSessionRuntimeOptions: owner,
  setSessionModel: owner,
  setSessionThinkingLevel: owner,
  setSessionFastMode: owner,
  cycleSessionModel: owner,
  clearQueue: owner,
  removeQueuedInput: owner,
  editQueuedFollowUp: owner,
  sendQueuedFollowUpNow: owner,
  scheduleMessage: owner,
  cancelScheduledMessage: owner,
  editScheduledMessage: owner,
  sendScheduledMessageNow: owner,
  syncTerminalSession: owner,
  setTerminalSessionTailEnabled: owner,
  followUp: owner,
  steer: owner,
  abort: owner,
  listSlashCommands: owner,
  getAutocompleteCapabilities: owner,
  autocompleteQuery: owner,
  autocompleteApply: owner,
  listRewindTargets: owner,
  getSessionDiff: owner,
  getSessionGitSummary: owner,
  getToolHistoryDetail: owner,
  rewindSession: owner,
  getSessionProjectionSnapshot: owner,
  answerExtensionUi: owner,
  // Waits on the supervisor that has the session and its projection commits; the primary does not know a child's session.
  awaitPickleSessionTerminal: owner,

  completePickleHandoff: primary("answers a request the primary raised (routed by requestId); its sessionId is the new Pickle's, which has no owner yet"),
  notifyMainOfPickleCompletion: primary("delivered to the primary's main agent; sessionId names the finished child Pickle"),
  getPickle: primary("CLI entry: the primary's bridge asks the app, which talks to the owner itself"),
  controlPickle: primary("CLI entry: the primary's bridge asks the app, which talks to the owner itself"),
  setPickleArchived: primary("CLI entry: the primary's bridge asks the app, which talks to the owner itself"),
  setPickleNotifications: primary("CLI entry: the primary's bridge asks the app, which talks to the owner itself"),
  deletePickle: primary("CLI entry: the primary's bridge asks the app, which deletes through the owner with deleteSession"),
  renamePickle: primary("CLI entry: the primary's bridge asks the app to rename"),
  renameStoredPickle: primary("offline rename: the primary writes the stored session while no child runs, and the app sends it there today"),
};

/** Every live daemon must receive these: each applies them to its own runtimes and answers once. */
export const FANOUT_COMMAND_TYPES: ReadonlySet<string> = new Set(["reloadPlugins", "reloadPiAuthentication"]);

/** A command with a `sessionId` that is not in the table (an unvalidated client) keeps the owner rule. */
export function routesToPrimary(type: string): boolean {
  return (SESSION_COMMAND_ROUTES as Record<string, CommandRoute | undefined>)[type]?.to === "primary";
}
