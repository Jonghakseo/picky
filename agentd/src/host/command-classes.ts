import type { AsyncTaskCommand } from "../domain/async-task-contract.js";
import { APP_SETTINGS_COMMAND_TYPES } from "./app-settings-protocol.js";
import { DOCK_LAYOUT_COMMAND_TYPES } from "./dock-layout-protocol.js";
import { PICKLE_FOLDERS_COMMAND_TYPES } from "./pickle-folders-protocol.js";
import { REPOSITORY_COMMAND_TYPES } from "./repository-protocol.js";
import { HUB_ACTIVITY_COMMAND_TYPES } from "./activity-ledger-protocol.js";
import { VAULT_IMPORT_COMMAND_TYPES } from "./vault-import-protocol.js";
import { REMOTE_ACCESS_COMMAND_TYPES } from "./remote-access-protocol.js";
import { PLUGIN_CATALOG_COMMAND_TYPES } from "./plugin-catalog-protocol.js";
import { CRON_JOBS_COMMAND_TYPES } from "./cron-jobs/cron-jobs-protocol.js";
import { VAULT_HOST_VALUES_COMMAND_TYPES, VAULT_REVEAL_COMMAND_TYPES } from "./vault-host-values-protocol.js";
import { SESSION_COMMAND_ROUTES, type SessionCommandType } from "./command-routing.js";

/**
 * What a command means for a Pickle's child daemon (docs/multi-platform-plan.md 6.5, step 2c-2b-2). The Host classifies by
 * effect, not by name, and the table is exhaustive: the type rejects a missing command at compile time and
 * `command-classes.test.ts` walks the protocol schema, so a new command cannot get a class by default.
 *
 * A session has one write-lease holder: its running child, otherwise the primary.
 *
 * - `runtime`: acts on the session's runtime. If no child runs and the session has a child home, the Host lends the
 *   lease, starts the child, holds the command until the child reports the session, and delivers it there.
 * - `record`: reads or writes the session's stored state. It goes to the lease holder, never starts a child, and waits while
 *   a handover (lending, starting, returning) is in flight, so it never lands on the daemon that is giving the lease up.
 *   A request that assumes a runtime but reaches a primary holding the lease ends clearly there (an abort with nothing to
 *   stop succeeds, an answer to a question that died with its child is "expired").
 * - `neverHeld`: answered where it is, never waits for a handover and never starts a child.
 * - `creation`: names a session the child makes itself; it goes to a ready child before that child has reported anything.
 * - `primary`: the primary answers it whatever holds the lease.
 * - `hostOnly`: moves the lease. The Host sends it on its own connection; a client's copy is rejected.
 * - `hostHandled`: the Host answers it itself and no daemon ever sees it (the dock layout and Pickle folder commands, step 2e; the repository queries, step 3a-3). It names no
 *   session at the top level, so it is in none of the session tables; `HOST_HANDLED_COMMAND_TYPES` lists them and
 *   `command-classes.test.ts` checks that no daemon schema does.
 */
export type CommandClass = "runtime" | "record" | "neverHeld" | "creation" | "primary" | "hostOnly" | "hostHandled";

/** Classes of every command that has a top-level `sessionId`. `setSessionArchived` and `setTerminalSessionTailEnabled` depend on their payload (`commandClass`). */
export const SESSION_COMMAND_CLASSES: Record<SessionCommandType, CommandClass> = {
  // MARK: Record: the stored session, or a runtime-assuming request that ends clearly on the primary.
  getAsyncControlContext: "record", // must not attach anything for a session the primary holds (blocker B1)
  renameSession: "record",
  setNotifyMainOnCompletion: "record",
  setNotifyMacOSOnCompletion: "record",
  setMuteCompletionUnread: "record",
  markSessionRead: "record",
  setSessionArchived: "record", // `archived: false` is a restore and is `runtime` (see `commandClass`)
  deleteSession: "record",
  getPickle: "record", // `picky pickle-show`: the owner describes its Pickle
  setPickleNotifications: "record",
  setPickleArchived: "record", // `archived: false` is a restore and is `runtime` (see `commandClass`)
  deletePickle: "record",
  renamePickle: "record",
  getSessionProjectionSnapshot: "record",
  awaitPickleSessionTerminal: "record", // the relay re-sends it when the lease moves
  abort: "record", // with no child there is nothing to stop: the primary answers success
  answerExtensionUi: "record", // a question that died with its child is answered "expired"; one a child holds goes to that child

  recordSystemNote: "record", // the Host's note after a popover action: it never starts a child for a line of text

  // MARK: Runtime
  recoverWorkingDirectory: "runtime",
  cycleSessionThinkingLevel: "runtime",
  listSessionRuntimeOptions: "runtime",
  setSessionModel: "runtime",
  setSessionThinkingLevel: "runtime",
  setSessionFastMode: "runtime",
  cycleSessionModel: "runtime",
  clearQueue: "runtime",
  removeQueuedInput: "runtime",
  editQueuedFollowUp: "runtime",
  sendQueuedFollowUpNow: "runtime",
  scheduleMessage: "runtime",
  cancelScheduledMessage: "runtime",
  editScheduledMessage: "runtime",
  sendScheduledMessageNow: "runtime",
  syncTerminalSession: "runtime",
  setTerminalSessionTailEnabled: "runtime", // `enabled: false` only stops tailing and is `record`
  followUp: "runtime",
  steer: "runtime",
  controlPickle: "runtime", // `pickleAction: "abort"` stops what runs and is `record` (see `commandClass`)
  listSlashCommands: "runtime",
  warmSession: "runtime", // a hint that starts a sleeping Pickle's child; the daemon answers at once
  getAutocompleteCapabilities: "runtime",
  autocompleteQuery: "runtime",
  autocompleteApply: "runtime",
  listRewindTargets: "runtime",
  rewindSession: "runtime",
  undoRewind: "runtime",

  // MARK: Never held
  getToolHistoryDetail: "neverHeld", // reads the file when no child runs
  commitRuntimeRelease: "neverHeld", // only the child that issued the approval can commit it; otherwise an error

  // MARK: Creation
  createEmptyPickleSession: "creation",
  createPickleFromHandoff: "creation",
  duplicatePickleSession: "creation", // `sessionId` is the copy's: its child is started in the source's folder and builds the copy from the source's stored record

  // MARK: Primary
  notifyMainOfPickleCompletion: "primary",

  // MARK: Host only
  lendSessionLease: "hostOnly",
  returnSessionLease: "hostOnly",
};

/**
 * Classes of the `asyncTaskCommand` kinds. Each one is bound to a live runtime (it carries the daemon and runtime
 * instance ids of the owner it was read from, and a daemon that is not that owner answers it "stale"), so none of them
 * can succeed on a child started for it: they go to the lease holder and never start one.
 */
export const ASYNC_TASK_KIND_CLASSES: Record<AsyncTaskCommand["type"], CommandClass> = {
  asyncTaskDetail: "record",
  cancelAsyncTask: "record",
  prepareSessionArchive: "record",
  executeSessionArchive: "record",
  prepareRuntimeRelease: "record",
  cancelRuntimeRelease: "record",
};

/**
 * The commands only the Host may send. `listLentSessionLeases` and `listOwnedSessions` name no session, so they are not in the
 * session tables; the lists of classes and routes cover commands with a session id only.
 */
export const HOST_ONLY_COMMAND_TYPES: ReadonlySet<string> = new Set([
  ...Object.entries(SESSION_COMMAND_CLASSES).filter(([, commandClass]) => commandClass === "hostOnly").map(([type]) => type),
  "listLentSessionLeases",
  "listOwnedSessions",
]);

/** The commands the Host answers itself: the dock layout, Pickle folder, settings, repository query, activity ledger, Vault import, remote access, and plugin catalog protocols (each list is in its `*-protocol.ts`). */
export const HOST_HANDLED_COMMAND_TYPES: ReadonlySet<string> = new Set([...DOCK_LAYOUT_COMMAND_TYPES, ...PICKLE_FOLDERS_COMMAND_TYPES, ...APP_SETTINGS_COMMAND_TYPES, ...REPOSITORY_COMMAND_TYPES, ...HUB_ACTIVITY_COMMAND_TYPES, ...VAULT_IMPORT_COMMAND_TYPES, ...REMOTE_ACCESS_COMMAND_TYPES, ...PLUGIN_CATALOG_COMMAND_TYPES, ...CRON_JOBS_COMMAND_TYPES, ...VAULT_HOST_VALUES_COMMAND_TYPES, ...VAULT_REVEAL_COMMAND_TYPES]);

/**
 * The class of one command. `setSessionArchived` with `archived: false` is a restore and needs a runtime;
 * `setTerminalSessionTailEnabled` with `enabled: false` only stops tailing. An unknown type is `record`: it never starts a child.
 */
export function commandClass(frame: Record<string, unknown>): CommandClass {
  const type = typeof frame.type === "string" ? frame.type : "";
  if (HOST_HANDLED_COMMAND_TYPES.has(type)) return "hostHandled";
  if (type === "asyncTaskCommand") {
    const kind = (frame.command as { type?: unknown } | undefined)?.type;
    return (typeof kind === "string" ? (ASYNC_TASK_KIND_CLASSES as Record<string, CommandClass | undefined>)[kind] : undefined) ?? "record";
  }
  // Validates a binding the caller's runtime issued: it goes to whoever holds the session and never starts a child for it.
  if (type === "validateCliCaller" || type === "whoami" || type === "runDeviceControl") return "record";
  if (type === "controlPickle" && frame.pickleAction === "abort") return "record";
  if ((type === "setSessionArchived" || type === "setPickleArchived") && frame.archived === false) return "runtime";
  if (type === "setTerminalSessionTailEnabled" && frame.enabled === false) return "record";
  return (SESSION_COMMAND_CLASSES as Record<string, CommandClass | undefined>)[type] ?? "record";
}

/** Consistency with the routing table: a command routed to the primary is `primary` or `hostOnly`, an owner-routed one is neither. */
export function classAgreesWithRoute(type: SessionCommandType): boolean {
  const toPrimary = SESSION_COMMAND_ROUTES[type].to === "primary";
  const commandClass = SESSION_COMMAND_CLASSES[type];
  return toPrimary === (commandClass === "primary" || commandClass === "hostOnly");
}
