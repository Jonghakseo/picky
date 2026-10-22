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
  // Only the child that issued the approval can commit it; the Host holds the ack until that child's process has exited.
  commitRuntimeRelease: owner,
  createEmptyPickleSession: owner,
  // Without a `sessionId` (the Pi handoff extension) the primary creates the Pickle; named, the Pickle's child does.
  createPickleFromHandoff: owner,
  // Always the primary: it builds the copy from the session's Pi file, so a Pickle whose child is running can be duplicated too.
  duplicatePickleSession: primary("builds the copy from the session file, whoever holds the session's write lease"),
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
  lendSessionLease: primary("Host-only lease command: the Host sends it on its own connection to the primary; a client's copy is rejected by the Host's session endpoint"),
  returnSessionLease: primary("Host-only lease command, as lendSessionLease"),
};

/**
 * Commands whose session id is not a top-level field. `path` walks the command to the id. Only a
 * field that decides which daemon acts belongs here. `command-routing.test.ts` walks the zod schema
 * and fails on a nested `sessionId` or `piSessionId` that is neither listed here nor reviewed as
 * not routing in `NESTED_SESSION_IDS_NOT_ROUTING` (in the test), so a new one cannot be missed.
 */
export const NESTED_SESSION_COMMAND_ROUTES = {
  // The wrapped command acts on one session's async control state, which its owner holds, like getAsyncControlContext.
  asyncTaskCommand: { path: ["command", "sessionId"], route: owner },
  // A caller binding lives in the process that runs the caller's runtime and only that process can validate it (`runtime/picky-cli-context.ts`).
  // The caller's session is held by its child, otherwise the primary (which also issues the main agent's "picky" binding).
  validateCliCaller: { path: ["callerContext", "sessionId"], route: owner },
} as const satisfies Partial<Record<Command["type"], { path: readonly string[]; route: CommandRoute }>>;

type NestedSessionCommandType = keyof typeof NESTED_SESSION_COMMAND_ROUTES;

/** Every live daemon must receive these: each applies them to its own runtimes and answers once. */
export const FANOUT_COMMAND_TYPES: ReadonlySet<string> = new Set(["reloadPlugins", "reloadPiAuthentication"]);

function nestedEntry(type: string): { path: readonly string[]; route: CommandRoute } | undefined {
  return (NESTED_SESSION_COMMAND_ROUTES as Record<string, { path: readonly string[]; route: CommandRoute } | undefined>)[type];
}

/** A command with a session id that is not in either table (an unvalidated client) keeps the owner rule. */
export function routesToPrimary(type: string): boolean {
  const route = (SESSION_COMMAND_ROUTES as Record<string, CommandRoute | undefined>)[type] ?? nestedEntry(type)?.route;
  return route?.to === "primary";
}

/** The session a command acts on: its top-level `sessionId`, or the nested one its type is listed with. */
export function commandSessionId(frame: Record<string, unknown>): string | undefined {
  const nested = typeof frame.type === "string" ? nestedEntry(frame.type) : undefined;
  let value: unknown = frame;
  for (const key of nested?.path ?? ["sessionId"]) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === "string" ? value : undefined;
}

export type { NestedSessionCommandType };
