/**
 * Running one `RemoteCommand` or `RemoteQuery` (docs/remote-pwa-implementation.md 2.7).
 *
 * Kept behind a small context interface rather than the whole gateway so the
 * mapping, the `macOffline` gate and the Pickle-create two-step can be tested
 * without sockets.
 */
import { isAbsolute } from "node:path";
import type { RepositoryDiffLimits } from "../domain/repository/diff-limits.js";
import type { RepositoryQuery } from "../host/repository/repository-types.js";
import type { AuditEvent, AuditRecorder } from "./audit.js";
import { HubRequestError } from "./hub-link.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import type { RemoteCommand, RemoteError, RemoteErrorCode, RemoteSessionQuery } from "../remote/protocol.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import { remoteAnswerNeedsMac, VAULT_SCOPE_MAC_ONLY_REASON } from "../remote/vault-approval.js";
import type { PickyAgentSession, PickyExtensionUiRequest } from "../protocol.js";
import { remoteToolDetail, remoteToolHistory } from "./tool-history.js";
import { planCommand, roomIdForCommand, type CommandPlan } from "./command-router.js";
import { DaemonCommandError, DaemonNoAnswerError, type DaemonCommand, type DaemonEvent, type DaemonLink } from "./daemon-link.js";
import { logGateway } from "./log.js";
import { RepositoryClientError, type RepositoryQueryResult, type RepositoryRemoteOutcome } from "./repository-client.js";
import { derivePickleSessionId, neutralPickleContext, trimmedPickleFolder } from "./pickle-creation.js";
import { summarizeShellCommand } from "./shell-audit.js";
import { checkInboxAdd, InboxAddFailed, InboxAddRefused, postInboxItem, type InboxAddCommand } from "./inbox-add.js";
import { bashCommandIn, submissionTextWithAttachments } from "./submission-text.js";

/** How long a new Pickle has to show up in the projection before its first message. */
export const PICKLE_CREATE_SETTLE_MS = 15_000;

/**
 * How long the Host gets to answer a creation. It holds the command while the Pickle's child starts (up to 40 s,
 * `childStartingHoldMs` in `host/session-relay.ts`), so the link's 10 s default would give up on a healthy creation. The Mac
 * app waits the same 60 s.
 */
export const PICKLE_CREATE_COMMAND_TIMEOUT_MS = 60_000;

/** The Host's answer to a creation whose session id is taken (`SESSION_ALREADY_EXISTS_CODE` in `host/child-lifecycle.ts`). */
const SESSION_ALREADY_EXISTS_CODE = "sessionAlreadyExists";

/** The daemon's own refusal text (`async-control-coordinator.ts`), so a phone sees the same words whichever side refuses. */
export const ARCHIVED_SESSION_REFUSAL = "Cannot send input to an archived session";

/** The daemon's own refusal text for a deletion of a Pickle that is not archived (`SessionSupervisor.deleteSession`). */
export const NOT_ARCHIVED_DELETE_REFUSAL = "Cannot delete a session that is not archived";

/** Why `main.new` is refused while the main conversation is busy: the phone shows its own words for this reason. */
export const MAIN_BUSY_REASON = "mainBusy";
export const MAIN_BUSY_REFUSAL = "Something is still in progress in the main conversation.";

/** The phone pins only a folder its sheet lists, and unpins only a pinned one: it never names a new folder on the Mac. */
export const UNLISTED_FOLDER_REFUSAL = "This folder is not in the New Pickle list";

export interface CommandContext {
  /**
   * The main conversation can be reached: Picky.app's hub is connected, or, with the app closed, the Host that started this
   * gateway is linked (`GatewayCore.mainRequest` sends the main commands straight to the primary then).
   */
  hubConnected: boolean;
  /**
   * Room commands can reach the Mac: the app is connected, or the Host that started this gateway is linked
   * (docs/host-background-mode.md U6). A context that leaves it out reads `hubConnected`, as before.
   */
  roomsReachable?: boolean;
  hubRequest: (deviceId: string, request: HubRequest) => Promise<unknown>;
  /**
   * The link to the Host, whose session endpoint acts as one daemon: it sends a command with a
   * `sessionId` to that session's owner and any other command to the primary.
   */
  daemon: () => DaemonLink | undefined;
  resolveUploads: (uploadIds: readonly string[]) => Promise<string[]>;
  waitForSession: (sessionId: string, timeoutMs: number) => Promise<boolean>;
  /** Drops a session the phone just deleted from the gateway's rooms; the Host announces a deletion to every client but the one that asked. */
  forgetSession?: (sessionId: string) => void;
  /**
   * Whether the gateway knows a Pickle is archived (`pickleArchivedState` in `rooms.ts`); `undefined` when it does not
   * know yet, and a context that cannot tell leaves it out. Only a known archive stops a message.
   */
  pickleArchivedState?: (sessionId: string) => boolean | undefined;
  /**
   * The room's own working folder, as the gateway's projection holds it: `undefined` for a session the gateway does not
   * know, an object without `cwd` for one that has no folder. A query never takes its folder from the phone.
   */
  sessionFolder: (sessionId: string) => { cwd?: string } | undefined;
  /**
   * The projection the gateway holds for a Pickle (log lines left out), for the tool history. `undefined` for a session it
   * does not know; a context that leaves it out knows none, and the tool history queries answer `notFound`.
   */
  sessionProjection?: (sessionId: string) => PickyAgentSession | undefined;
  /**
   * Whether the gateway holds the session's whole tool list (`SessionProjectionEntry.toolsComplete`: a large session's
   * snapshot leaves it out, and single calls arriving after that do not make it whole). Missing: whole.
   */
  sessionToolsComplete?: (sessionId: string) => boolean;
  /** Whether a list question gets an audit line (`ToolListAuditThrottle`). Missing: every question is logged. */
  recordsToolListQuery?: (deviceId: string, sessionId: string) => boolean;
  /**
   * Whether the New Pickle sheet can (un)pin this folder: for `pinned` true a folder listed as recent or frequent, for false a
   * pinned one. A context that leaves it out lists nothing, so every pin is refused.
   */
  listedFolder?: (cwd: string, pinned: boolean) => boolean;
  /**
   * The question the gateway holds open for a room: a Pickle's `pendingExtensionUiRequest`, or the main conversation's
   * (`sessionId` undefined). An answer is checked against it (`remoteAnswerNeedsMac`); a context that leaves it out holds
   * nothing, so an answer choosing the Mac-only Vault scope is refused.
   */
  pendingQuestion?: (sessionId: string | undefined) => PickyExtensionUiRequest | undefined;
  /**
   * The user let the phone and web answer a Vault approval with "Always allow" (`remoteAccess.webVaultAlwaysAllow`, read fresh
   * from the settings file). A context that leaves it out never allows it.
   */
  webVaultAlwaysAllow?: () => boolean;
  /** One question to the Host's repository service (`repository-client.ts`); rejects with `RepositoryClientError`. */
  queryRepository: (cwd: string, query: RepositoryQuery) => Promise<RepositoryQueryResult>;
  /**
   * `git push` or `git pull` in a folder through the Host (`runRepositoryRemote` in `repository-client.ts`); rejects with
   * `RepositoryClientError`. A context without it cannot run git, and the command is refused.
   */
  runRepositoryRemote?: (cwd: string, action: "push" | "pull") => Promise<RepositoryRemoteOutcome>;
  /** The connection's recorder: the device's lines carry its address (`AuditLog.forAddress`). */
  audit: AuditRecorder;
  /**
   * A turn, a question, or anything else of the main conversation is under way, which is when Telegram's `/new` refuses too. A
   * context that leaves it out refuses every new conversation.
   */
  mainConversationBusy?: () => boolean;
  /** A paired device's name, the source an inbox item from it shows on the Mac. */
  deviceName?: (deviceId: string) => string | undefined;
  /**
   * An item this device put in to arrive now is on its way to the Host (`inbox.add` without a time): its arrival is not pushed
   * back to this device (`OwnInboxPosts`). `itemId` resolves with the item's id, or undefined when the post failed.
   */
  onInboxPost?: (deviceId: string, itemId: Promise<string | undefined>) => void;
  /** Turns this device's pushes for a room off or on (`push.mute`). A context without it cannot, and the command is refused. */
  setRoomMuted?: (deviceId: string, roomId: string, muted: boolean) => Promise<void>;
  onMainSend: (deviceId: string) => void;
  /** The main turn ended without a daemon event: aborted, or the submit failed. */
  onMainSettled: () => void;
}

export class RemoteCommandError extends Error {
  constructor(readonly code: RemoteErrorCode, message: string, readonly reason?: string) {
    super(message);
  }

  toRemoteError(): RemoteError {
    return { code: this.code, message: this.message, ...(this.reason !== undefined ? { reason: this.reason } : {}) };
  }
}

/** A daemon code is a short identifier; anything else (a sentence, a path) is not forwarded as one. */
const DAEMON_REASON_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export async function executeCommand(
  context: CommandContext,
  deviceId: string,
  command: RemoteCommand,
  /** The phone's id for this command: a retry carries the same one, which is what makes a creation repeatable. */
  commandId: string,
): Promise<unknown> {
  // The device's own choice, kept here: it needs no Mac.
  if (command.type === "push.mute") return await muteRoom(context, deviceId, command.roomId, command.muted);
  if (!(context.roomsReachable ?? context.hubConnected)) throw new RemoteCommandError("macOffline", "Picky on the Mac is not connected.");

  refuseUnsafeCommand(context, deviceId, command);
  refuseNewConversationWhileBusy(context, command);
  const inboxItem = checkedInboxItemOf(command);

  const text = await buildCommandText(context, command);
  recordCommandAudit(context, deviceId, command, text, commandId, inboxItem);
  const plan = planCommand({ command, ...(text !== undefined ? { text } : {}) });

  switch (plan.target) {
    // The Host picks the daemon: a session command goes to that session's owner, a main one to the primary.
    case "daemon":
    case "primaryDaemon":
      return await sendToDaemon(context, plan);
    case "repositoryRemote":
      return await gitRemote(context, plan.sessionId, plan.action);
    case "hub": {
      if (plan.request.type === "main.send") context.onMainSend(deviceId);
      try {
        const result = await context.hubRequest(deviceId, plan.request);
        if (plan.request.type === "main.abort") context.onMainSettled();
        return result;
      } catch (error) {
        if (plan.request.type === "main.send") context.onMainSettled();
        return rethrowAsRemote(error);
      }
    }
    case "pickleCreate":
      return createPickle(context, derivePickleSessionId(deviceId, commandId), plan);
    case "pickleDuplicate":
      return duplicatePickle(context, derivePickleSessionId(deviceId, commandId), plan.sourceSessionId);
    case "pushMute":
      return await muteRoom(context, deviceId, plan.roomId, plan.muted);
    case "inboxAdd":
      return await addInboxItem(context, deviceId, plan.command, inboxItem);
  }
}

type CheckedInboxItem = ReturnType<typeof checkInboxAdd>;

/** `inbox.add` with a time was refused by the Host's rate limit: its hourly limit, or its cap on items waiting for their time. */
export const INBOX_SCHEDULE_LIMITED = "inboxScheduleLimited";

/** `inbox.add` left for the Host and no answer came back: whether the item was kept is not known. */
export const INBOX_OUTCOME_UNKNOWN = "inboxOutcomeUnknown";

/** An item the Host would refuse anyway is refused here, with a reason the phone words (`inbox-add.ts`). Other commands: undefined. */
function checkedInboxItemOf(command: RemoteCommand): CheckedInboxItem | undefined {
  if (command.type !== "inbox.add") return undefined;
  try {
    return checkInboxAdd(command, Date.now());
  } catch (error) {
    if (error instanceof InboxAddRefused) throw new RemoteCommandError("invalid", error.message, error.reason);
    throw error;
  }
}

/**
 * Quick capture: the Host's mailbox takes the item (no daemon, no model turn, nothing on the Mac's screen but what an arriving
 * item already shows). The files are the phone's uploads, resolved here to the gateway's own folder; an id it does not hold is
 * refused. The Host's refusals keep their code as the reason; its rate limit is `rateLimited`.
 */
async function addInboxItem(context: CommandContext, deviceId: string, command: InboxAddCommand, checked: CheckedInboxItem | undefined): Promise<unknown> {
  const item = checked ?? checkInboxAdd(command, Date.now());
  const host = requireDaemon(context);
  const uploadIds = command.uploadIds ?? [];
  const attachments = uploadIds.length === 0 ? [] : await context.resolveUploads(uploadIds).catch((error: unknown) => {
    throw new RemoteCommandError("notFound", error instanceof Error ? error.message : "Attachment is unavailable.");
  });
  const arrivesNow = item.deliverAt === undefined;
  return await postInboxItem(
    host,
    {
      ...item,
      attachments,
      deviceName: context.deviceName?.(deviceId),
      // Scoped to the device, so one phone's key never answers another's add.
      ...(command.requestKey !== undefined ? { requestKey: `${deviceId}/${command.requestKey}` } : {}),
    },
    arrivesNow ? (itemId) => context.onInboxPost?.(deviceId, itemId) : undefined,
  ).catch((error: unknown) => {
    if (error instanceof InboxAddFailed) {
      if (error.code !== "inboxRateLimited") throw new RemoteCommandError("rejected", error.message, error.code);
      // The Host uses one code for its hourly limit and for its cap on items still waiting for their time, which only an
      // arrival lifts. An item with a time may have met either, so the phone is told so; one without a time met the hourly one.
      throw new RemoteCommandError("rateLimited", error.message, item.deliverAt === undefined ? error.code : INBOX_SCHEDULE_LIMITED);
    }
    // The post left but no answer came (the wait ran out, the link dropped): the Host may have kept the item, so the phone
    // asks the person to look in the Mac's inbox before adding it again rather than "try again".
    if (error instanceof DaemonNoAnswerError) {
      throw new RemoteCommandError("timeout", error.message, INBOX_OUTCOME_UNKNOWN);
    }
    return rethrowAsRemote(error);
  });
}

/** Telegram's `/new` refuses the same way (`MessengerChannel.newCommand`): a new conversation would cut what is under way. */
function refuseNewConversationWhileBusy(context: CommandContext, command: RemoteCommand): void {
  if (command.type === "main.new" && context.mainConversationBusy?.() !== false) {
    throw new RemoteCommandError("rejected", MAIN_BUSY_REFUSAL, MAIN_BUSY_REASON);
  }
}

async function muteRoom(context: CommandContext, deviceId: string, roomId: string, muted: boolean): Promise<undefined> {
  if (!context.setRoomMuted) throw new RemoteCommandError("unsupported", "This gateway cannot turn a room's notifications off.");
  context.audit.record({ action: "push.mute", deviceId, roomId, muted });
  await context.setRoomMuted(deviceId, roomId, muted);
  return undefined;
}

/**
 * Commands the gateway stops itself, before anything is forwarded:
 * - A message to an archived Pickle: the daemon refuses it too, but a forwarded command is a runtime command: the Host starts the
 *   Pickle's child first, and an archived Pickle's child is never idle-released.
 * - A deletion of a Pickle that is not known to be archived: the daemon refuses that too, but only the Mac's own list says what is
 *   archived, so a state not known yet never deletes anything for good.
 * - An answer that would "always allow" a Vault item: that choice is made only at the Mac (plan decision 15), whatever the
 *   page offered. Nothing reaches the daemon, so the question stays open for another answer.
 */
const ARCHIVED_SESSION_QUERY_REFUSAL = "This Pickle is archived. Restore it first.";
const WAKING_QUERIES: ReadonlySet<RemoteSessionQuery["type"]> = new Set([
  "session.slashCommands",
  "session.rewindTargets",
  "session.autocomplete.capabilities",
  "session.autocomplete.query",
  "session.autocomplete.apply",
]);

/** These are runtime commands: the Host would start an archived Pickle's child for them, and that child is never idle-released. */
function refuseWakingQuery(context: CommandContext, query: RemoteSessionQuery): void {
  if (WAKING_QUERIES.has(query.type) && context.pickleArchivedState?.(query.sessionId) === true) {
    throw new RemoteCommandError("rejected", ARCHIVED_SESSION_QUERY_REFUSAL);
  }
}

function refuseUnsafeCommand(context: CommandContext, deviceId: string, command: RemoteCommand): void {
  if ((command.type === "session.send" || command.type === "session.schedule") && context.pickleArchivedState?.(command.sessionId) === true) {
    throw new RemoteCommandError("rejected", ARCHIVED_SESSION_REFUSAL);
  }
  if (command.type === "pickle.folder.pin" && context.listedFolder?.(command.cwd, command.pinned) !== true) {
    throw new RemoteCommandError("rejected", UNLISTED_FOLDER_REFUSAL);
  }
  if (command.type === "session.delete" && context.pickleArchivedState?.(command.sessionId) !== true) {
    throw new RemoteCommandError("rejected", NOT_ARCHIVED_DELETE_REFUSAL);
  }
  if (command.type === "session.answer" || command.type === "main.answer") {
    const pending = context.pendingQuestion?.(command.type === "session.answer" ? command.sessionId : undefined);
    if (remoteAnswerNeedsMac(pending, command.requestId, command.value, () => context.webVaultAlwaysAllow?.() === true)) {
      // The page never offers this answer, so it came from an old page or a script: worth a line in the audit log.
      context.audit.record({ action: "command.refused", deviceId, type: command.type, sessionId: roomIdForCommand(command) ?? MAIN_ROOM_ID, reason: VAULT_SCOPE_MAC_ONLY_REASON });
      throw new RemoteCommandError("rejected", VAULT_ALWAYS_REFUSAL, VAULT_SCOPE_MAC_ONLY_REASON);
    }
  }
}

export const VAULT_ALWAYS_REFUSAL = "Always allow can be chosen only on the Mac.";

/**
 * The Pickle is named here and created by the Host, which starts its child: the same command the Mac app sends. The id comes from
 * the phone's command, so a retry (the phone resends an unanswered command with the same id) finds its Pickle instead of
 * making a second one. The first message is not part of the creation: it waits for the projection and goes as a follow-up.
 */
async function createPickle(
  context: CommandContext,
  sessionId: string,
  { cwd, text, newWorktree, dockGroupId }: Extract<CommandPlan, { target: "pickleCreate" }>,
): Promise<{ sessionId: string }> {
  const daemon = requireDaemon(context);
  const folder = trimmedPickleFolder(cwd);
  // As the app sends them (`PickySessionViewModel.createEmptyPickleSession`): the Host makes the worktree and places the Pickle in
  // the group. A resend with the same id meets `sessionAlreadyExists`, and the Host takes back a worktree it made for it.
  const created = await daemon.send(
    {
      type: "createEmptyPickleSession",
      sessionId,
      context: neutralPickleContext(sessionId, folder, new Date()),
      ...(newWorktree ? { newWorktree: true } : {}),
      ...(dockGroupId ? { dockGroupId } : {}),
    },
    PICKLE_CREATE_COMMAND_TIMEOUT_MS,
  ).then(() => true, (error: unknown) => {
    if (error instanceof DaemonCommandError && error.code === SESSION_ALREADY_EXISTS_CODE) return false;
    return rethrowCreationFailure(daemon, error);
  });

  if (!created) {
    // This command ran before: its first try made the Pickle (a creation still in flight, or one whose answer was lost). It
    // is not created again, and its first message is not sent again: the first try may already have delivered it. The first
    // try may still be inside the Host's start hold, so this waits as long as a creation may take, not the settle wait.
    const present = await context.waitForSession(sessionId, PICKLE_CREATE_COMMAND_TIMEOUT_MS);
    if (!present) throw new RemoteCommandError("timeout", "The new Pickle did not start in time.");
    return { sessionId };
  }
  // Off the answer's path, as in the app: the link's 10 s default must not eat into the phone's own 60 s. A retry does not
  // record: its first try created the Pickle.
  if (folder) void recordPickleFolder(daemon, folder);
  if (!text) return { sessionId };

  // The new Pickle's daemon has to exist and the Host has to project the session before it can accept
  // a message, so the first prompt waits for the projection rather than racing it.
  const ready = await context.waitForSession(sessionId, PICKLE_CREATE_SETTLE_MS);
  if (!ready) throw new RemoteCommandError("timeout", "The new Pickle did not start in time.");
  await requireDaemon(context).send({ type: "followUp", sessionId, text }).catch(rethrowAsRemote);
  return { sessionId };
}

async function sendToDaemon(context: CommandContext, plan: Extract<CommandPlan, { target: "daemon" | "primaryDaemon" }>): Promise<unknown> {
  const daemon = requireDaemon(context);
  if (plan.target === "daemon" && plan.command.type === "rewindSession") return await rewindSession(daemon, plan.sessionId, plan.command, plan.timeoutMs);
  await daemon.send(plan.command, plan.timeoutMs).catch(rethrowAsRemote);
  if (plan.target === "daemon" && plan.command.type === "deleteSession") context.forgetSession?.(plan.sessionId);
  return undefined;
}

/** What `DaemonLink.request` says when the command was acknowledged without the reply event it waited for. */
const NO_REPLY_MESSAGE = "daemon returned no reply";

/**
 * A rewind answers with the daemon's `sessionRewound` event, which carries what the HUD shows afterwards: how many of the user's
 * messages left, whether the rewind can be undone, the message that went back to the input box (the phone puts it in its
 * composer), and the ids of the messages it removed (the phone keeps the undo row until the conversation's last message,
 * those aside, changes, which is when the daemon refuses the undo). The event comes before the acknowledgement; a rewind acknowledged without it still succeeded, so the phone is told
 * "done" without those details rather than "failed".
 */
async function rewindSession(daemon: DaemonLink, sessionId: string, command: DaemonCommand, timeoutMs: number | undefined): Promise<unknown> {
  const event = await daemon.request(
    command,
    (candidate) => candidate.type === "sessionRewound" && candidate.sessionId === sessionId,
    timeoutMs,
  ).catch((error: unknown) => {
    if (error instanceof Error && error.message === NO_REPLY_MESSAGE) return undefined;
    return rethrowAsRemote(error);
  });
  if (!event) return undefined;
  return {
    ...(typeof event.removedMessageCount === "number" ? { removedMessageCount: event.removedMessageCount } : {}),
    ...(typeof event.undoAvailable === "boolean" ? { undoAvailable: event.undoAvailable } : {}),
    ...(typeof event.editorText === "string" && event.editorText !== "" ? { editorText: event.editorText } : {}),
    ...(Array.isArray(event.removedIds) && event.removedIds.length > 0 ? { removedIds: event.removedIds } : {}),
  };
}

/**
 * `git push` or `git pull` in the room's own folder, run by the Host as for the Mac's chip. The phone gets the outcome only:
 * git's output can hold remote URLs. A wait that ran out or a dropped link is `unknown`, not a failure, as on the Mac: the
 * phone asks for the Git summary again and that shows what happened.
 */
async function gitRemote(context: CommandContext, sessionId: string, action: "push" | "pull"): Promise<{ outcome: "succeeded" | "failed" | "unknown" }> {
  const session = context.sessionFolder(sessionId);
  if (!session) throw new RemoteCommandError("notFound", "This Pickle is not known.");
  const cwd = session.cwd?.trim();
  if (!cwd || !isAbsolute(cwd)) throw new RemoteCommandError("rejected", "This Pickle has no working folder.");
  if (!context.runRepositoryRemote) throw new RemoteCommandError("unsupported", "This gateway cannot run git.");
  const result = await context.runRepositoryRemote(cwd, action).catch((error: unknown) => {
    if (error instanceof RepositoryClientError) throw new RemoteCommandError(error.code, error.message);
    return rethrowAsRemote(error);
  });
  if (result.kind === "unknown") return { outcome: "unknown" };
  return { outcome: result.exitCode === 0 ? "succeeded" : "failed" };
}

/**
 * The copy is named here and created by the Host, like a new Pickle: the same command the Mac app sends
 * (`PickySessionViewModel.duplicate`), which names the copy and the source and lets the Host start the copy's child. The id
 * comes from the phone's command, so a resend of an unanswered duplicate finds its copy instead of making a second one.
 */
async function duplicatePickle(context: CommandContext, sessionId: string, sourceSessionId: string): Promise<{ sessionId: string }> {
  const daemon = requireDaemon(context);
  const created = await daemon.send(
    { type: "duplicatePickleSession", sessionId, sourceSessionId },
    PICKLE_CREATE_COMMAND_TIMEOUT_MS,
  ).then(() => true, (error: unknown) => {
    if (error instanceof DaemonCommandError && error.code === SESSION_ALREADY_EXISTS_CODE) return false;
    return rethrowCreationFailure(daemon, error);
  });
  if (!created) {
    const present = await context.waitForSession(sessionId, PICKLE_CREATE_COMMAND_TIMEOUT_MS);
    if (!present) throw new RemoteCommandError("timeout", "The new Pickle did not start in time.");
  }
  return { sessionId };
}

/**
 * The Host answers a creation it could not carry out (its child failed to start, the Host is shutting down, the child did not
 * become ready in time) with the owner-unavailable code, which `rethrowAsRemote` reads as the Mac being away. While the link to
 * the Host is up that is a failed creation, so the phone gets the Host's reason as a rejection.
 */
function rethrowCreationFailure(daemon: DaemonLink, error: unknown): never {
  if (error instanceof DaemonCommandError && daemon.connected && (error.code === "primaryUnavailable" || error.code === "sessionOwnerUnavailable")) {
    throw new RemoteCommandError("rejected", error.message);
  }
  return rethrowAsRemote(error);
}

/** Like the HUD, a new Pickle's folder joins the recent list. Best effort: a refusal (for example, the list is not seeded yet) never fails the creation. */
async function recordPickleFolder(daemon: DaemonLink, cwd: string): Promise<void> {
  await daemon.send({ type: "recordPickleFolder", cwd }).catch((error: unknown) => {
    logGateway("pickle folder not recorded", { error: error instanceof Error ? error.message : String(error) });
  });
}

function requireDaemon(context: CommandContext): DaemonLink {
  const daemon = context.daemon();
  if (!daemon) throw new RemoteCommandError("macOffline", "Picky on the Mac is not reachable right now.");
  return daemon;
}

async function buildCommandText(context: CommandContext, command: RemoteCommand): Promise<string | undefined> {
  if (!("text" in command) || command.text === undefined) return undefined;
  const uploadIds = "uploadIds" in command ? command.uploadIds ?? [] : [];
  if (uploadIds.length === 0) {
    // A message may be images only, so its schema lets the text be empty; with no upload either there is nothing to send.
    if (command.text.trim().length === 0) throw new RemoteCommandError("rejected", "A message needs text or an attachment.");
    return command.text;
  }
  const paths = await context.resolveUploads(uploadIds).catch((error: unknown) => {
    throw new RemoteCommandError("notFound", error instanceof Error ? error.message : "Attachment is unavailable.");
  });
  return submissionTextWithAttachments(command.text, paths);
}

function recordCommandAudit(
  context: CommandContext,
  deviceId: string,
  command: RemoteCommand,
  text: string | undefined,
  commandId: string,
  inboxItem: CheckedInboxItem | undefined,
): void {
  const shellCommand = text ? bashCommandIn(text) : undefined;
  // A creation names its Pickle here, before anything is sent, so the log can tie it to the room it made.
  const sessionId = command.type === "pickle.create" ? derivePickleSessionId(deviceId, commandId) : roomIdForCommand(command);
  context.audit.record({
    action: "command",
    deviceId,
    type: command.type,
    ...(sessionId ? { sessionId } : {}),
    ...(text !== undefined ? { textChars: text.length } : {}),
    ...(shellCommand ? summarizeShellCommand(shellCommand) : {}),
    // A push or pull leaves the Mac for a remote: the log says which one.
    ...(command.type === "session.gitRemote" ? { gitAction: command.action } : {}),
    // A new worktree adds a branch and a folder on the Mac; a pin changes the Mac's list. Which one, not the path.
    ...(command.type === "pickle.create" && command.newWorktree === true ? { newWorktree: true as const } : {}),
    ...(command.type === "pickle.folder.pin" ? { folderPin: command.pinned ? "pin" as const : "unpin" as const } : {}),
    // Which alarm the phone stopped or snoozed on the Mac.
    ...(command.type === "alarm.dismiss" || command.type === "alarm.snooze" ? { alarmId: command.alarmId } : {}),
    // A copy is a new Pickle too: the log names it next to the Pickle it was made from.
    ...(command.type === "session.duplicate" ? { createdSessionId: derivePickleSessionId(deviceId, commandId) } : {}),
    ...inboxAuditFields(command, inboxItem),
  });
}

/** An inbox item's sizes and whether it waits for a time; never its title, body, file names or the time itself. */
function inboxAuditFields(command: RemoteCommand, item: CheckedInboxItem | undefined): Partial<Extract<AuditEvent, { action: "command" }>> {
  if (command.type !== "inbox.add" || !item) return {};
  return {
    titleChars: item.title.length,
    bodyChars: item.body?.length ?? 0,
    attachments: command.uploadIds?.length ?? 0,
    scheduled: item.deliverAt !== undefined,
  };
}

type ToolHistoryQuery = Extract<RemoteSessionQuery, { type: "session.toolHistory" | "session.toolDetail" }>;

export async function executeQuery(context: CommandContext, query: RemoteSessionQuery, deviceId?: string): Promise<unknown> {
  if (query.type === "session.toolHistory" || query.type === "session.toolDetail") return await toolHistoryQuery(context, deviceId, query);
  return await ownerQuery(context, query);
}

/** The queries one daemon or the Host's repository service answers about a room. */
async function ownerQuery(context: CommandContext, query: Exclude<RemoteSessionQuery, ToolHistoryQuery>): Promise<unknown> {
  const owner = context.daemon();
  if (!owner) throw new RemoteCommandError("macOffline", "Picky on the Mac is not reachable right now.");
  refuseWakingQuery(context, query);

  if (query.type === "session.runtimeOptions") {
    const event = await owner.request(
      { type: "listSessionRuntimeOptions", sessionId: query.sessionId },
      (candidate) => candidate.type === "sessionRuntimeOptionsSnapshot" && candidate.sessionId === query.sessionId,
    ).catch(rethrowAsRemote);
    return event;
  }

  if (query.type === "session.slashCommands") {
    const event = await owner.request(
      { type: "listSlashCommands", sessionId: query.sessionId },
      (candidate) => candidate.type === "slashCommandsSnapshot" && candidate.sessionId === query.sessionId,
    ).catch(rethrowAsRemote);
    return { commands: Array.isArray(event.commands) ? event.commands : [] };
  }

  if (query.type === "session.rewindTargets") {
    // The snapshot answers by the command's id (`requestId`), so two pickers open at once never take each other's rows.
    let commandId = "";
    const event = await owner.request(
      (id) => {
        commandId = id;
        return { type: "listRewindTargets", sessionId: query.sessionId };
      },
      (candidate) => candidate.type === "rewindTargetsSnapshot" && candidate.sessionId === query.sessionId && candidate.requestId === commandId,
    ).catch(rethrowAsRemote);
    return { targets: Array.isArray(event.targets) ? event.targets : [] };
  }

  if (query.type === "session.autocomplete.capabilities") {
    const event = await requestAutocomplete(owner, query.sessionId, "autocompleteCapabilitiesSnapshot", () => ({
      type: "getAutocompleteCapabilities",
      sessionId: query.sessionId,
    }));
    return {
      generation: typeof event.generation === "number" ? event.generation : 0,
      triggerCharacters: Array.isArray(event.triggerCharacters) ? event.triggerCharacters.filter((item: unknown): item is string => typeof item === "string") : [],
    };
  }

  if (query.type === "session.autocomplete.query") {
    const event = await requestAutocomplete(owner, query.sessionId, "autocompleteSuggestionsSnapshot", () => ({
      type: "autocompleteQuery",
      sessionId: query.sessionId,
      generation: query.generation,
      lines: query.lines,
      cursorLine: query.cursorLine,
      cursorCol: query.cursorCol,
      ...(query.force !== undefined ? { force: query.force } : {}),
      draftRevision: 0,
      draftFingerprint: AUTOCOMPLETE_DRAFT_FINGERPRINT,
    }));
    return {
      generation: event.generation,
      ...(typeof event.prefix === "string" ? { prefix: event.prefix } : {}),
      items: Array.isArray(event.items) ? event.items : [],
    };
  }

  if (query.type === "session.autocomplete.apply") {
    const event = await requestAutocomplete(owner, query.sessionId, "autocompleteCompletionApplied", () => ({
      type: "autocompleteApply",
      sessionId: query.sessionId,
      generation: query.generation,
      lines: query.lines,
      cursorLine: query.cursorLine,
      cursorCol: query.cursorCol,
      ...(query.force !== undefined ? { force: query.force } : {}),
      draftRevision: 0,
      draftFingerprint: AUTOCOMPLETE_DRAFT_FINGERPRINT,
      item: query.item,
      prefix: query.prefix,
    }));
    return { generation: event.generation, lines: event.lines, cursorLine: event.cursorLine, cursorCol: event.cursorCol };
  }

  if (query.type === "session.gitSummary") return await gitSummary(context, query.sessionId);
  if (query.type === "session.commits") return await sessionCommits(context, query.sessionId);
  if (query.type === "session.commitDiff") return await sessionCommitDiff(context, query.sessionId, query.hash);
  return await sessionDiff(context, query.sessionId, query.scope);
}

/**
 * The list is answered from what the gateway holds, so it works while the Host link is down, as the room's own content
 * does; one call's text is read by the session's owner.
 */
async function toolHistoryQuery(context: CommandContext, deviceId: string | undefined, query: ToolHistoryQuery): Promise<unknown> {
  if (query.type === "session.toolDetail") return await toolDetail(context, deviceId, query);
  const session = knownToolSession(context, query.sessionId);
  if (deviceId && context.recordsToolListQuery?.(deviceId, query.sessionId) !== false) auditToolQuery(context, deviceId, query.type, query.sessionId);
  return remoteToolHistory(session, { start: query.start, end: query.end }, context.sessionToolsComplete?.(query.sessionId) !== false);
}

/** A Pickle the gateway holds; the Picky room and a session it does not know have no tool history to show. */
function knownToolSession(context: CommandContext, sessionId: string): PickyAgentSession {
  const session = sessionId === MAIN_ROOM_ID ? undefined : context.sessionProjection?.(sessionId);
  if (!session) throw new RemoteCommandError("notFound", "This Pickle is not known.");
  return session;
}

function auditToolQuery(context: CommandContext, deviceId: string | undefined, type: "session.toolHistory" | "session.toolDetail", sessionId: string): void {
  if (deviceId) context.audit.record({ action: "query", deviceId, type, sessionId });
}

/**
 * One part of one call, read by the session's owner from the Pi session file (`getToolHistoryDetail`, as the Mac's
 * `PickyToolHistorySource.load`). The gateway names the file from the projection it holds, so the phone never sends a
 * path, and asks only about a call that projection lists. The Host answers where the session is and never starts a child
 * for it (`neverHeld`), so an idle or archived Pickle is read without waking it.
 */
async function toolDetail(
  context: CommandContext,
  deviceId: string | undefined,
  query: Extract<RemoteSessionQuery, { type: "session.toolDetail" }>,
): Promise<unknown> {
  const session = knownToolSession(context, query.sessionId);
  if (!(session.tools ?? []).some((tool) => tool.toolCallId === query.toolCallId)) {
    throw new RemoteCommandError("notFound", "This call is not in the Pickle's history.");
  }
  auditToolQuery(context, deviceId, query.type, query.sessionId);
  const expectedSessionFile = session.piSessionFilePath?.trim();
  if (!expectedSessionFile) return { status: "unavailable", reason: "noSessionFile" };
  const owner = context.daemon();
  if (!owner || !owner.connected) throw new RemoteCommandError("macOffline", "Picky on the Mac is not reachable right now.");
  let commandId = "";
  const event = await owner.request(
    (id) => {
      commandId = id;
      return { type: "getToolHistoryDetail", sessionId: query.sessionId, toolCallId: query.toolCallId, expectedSessionFile, part: query.part };
    },
    (candidate) => candidate.type === "toolHistoryDetailResult" && candidate.sessionId === query.sessionId && candidate.requestId === commandId,
  ).catch(rethrowAsRemote);
  return remoteToolDetail(event);
}

/** The daemon echoes the draft revision and fingerprint; the phone checks staleness itself, so these carry no meaning. */
const AUTOCOMPLETE_DRAFT_FINGERPRINT = "remote";

/**
 * One autocomplete question to the Pickle's daemon. The answer is matched by the command's own id, so a query and an apply that are
 * in flight together on one Pickle never take each other's reply.
 */
async function requestAutocomplete(
  owner: DaemonLink,
  sessionId: string,
  replyType: string,
  command: () => DaemonCommand,
): Promise<DaemonEvent> {
  let commandId = "";
  return await owner.request(
    (id) => {
      commandId = id;
      return command();
    },
    (candidate) => candidate.type === replyType && candidate.sessionId === sessionId && candidate.requestId === commandId,
  ).catch(rethrowAsRemote);
}

/** What the phone is told for a room that has no folder to ask about, or one that is not a repository. */
const NOT_A_REPOSITORY_SUMMARY = { kind: "summary", error: { code: "notGitRepository" } } as const;

/**
 * What the phone takes of a diff: 200 KiB a file, 2 MiB in all, 200 files. The phone's own policy; the Host applies it to the
 * document it answers with (plan 7.2 decision 3).
 */
const PHONE_DIFF_LIMITS: RepositoryDiffLimits = {
  maxFileBytes: 200 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
  maxFiles: 200,
};

/**
 * Asks the Host one question about the room's own folder, for a query that has no folder of its own to ask about. The room has to
 * be known and the folder absolute; a failure of the question is in the document the Host answers, which the phone gets reduced
 * to its code (the Host's message can name paths outside the room's folder).
 */
async function askAboutRoomFolder(
  context: CommandContext,
  sessionId: string,
  ask: (cwd: string) => Promise<unknown>,
  notARepository: unknown,
): Promise<unknown> {
  const session = context.sessionFolder(sessionId);
  if (!session) throw new RemoteCommandError("notFound", "This Pickle is not known.");
  const cwd = session.cwd?.trim();
  if (!cwd || !isAbsolute(cwd)) return notARepository;
  return await ask(cwd).catch((error: unknown) => {
    if (error instanceof RepositoryClientError) throw new RemoteCommandError(error.code, error.message);
    return rethrowAsRemote(error);
  });
}

/**
 * The phone's Git summary is the Host's `summary` document for the room's own folder (the same answer the Mac's chip reads).
 */
async function gitSummary(context: CommandContext, sessionId: string): Promise<unknown> {
  return await askAboutRoomFolder(
    context,
    sessionId,
    async (cwd) => withoutErrorMessage((await context.queryRepository(cwd, { kind: "summary" })).document),
    NOT_A_REPOSITORY_SUMMARY,
  );
}

/**
 * Asks the Host a question that needs the repository's facts, as the Mac asks: probe the room's folder first, then send the
 * probe's facts and its root with the question, so the Host starts no git to find the repository again. A folder that is not a
 * repository answers `notGitRepository` for the question's own `kind`; any failure document is reduced to its code.
 */
async function askAboutRepository(
  context: CommandContext,
  sessionId: string,
  kind: "diff" | "commits",
  ask: (facts: NonNullable<ReturnType<typeof probeFacts>>) => Promise<RepositoryQueryResult>,
): Promise<unknown> {
  const notARepository = { kind, error: { code: "notGitRepository" } } as const;
  return await askAboutRoomFolder(
    context,
    sessionId,
    async (cwd) => {
      const probed = (await context.queryRepository(cwd, { kind: "probe" })).document;
      if (isErrorDocument(probed)) return withoutErrorMessage(probed, kind);
      const facts = probeFacts(probed);
      if (!facts) return notARepository;
      return withoutErrorMessage((await ask(facts)).document, kind);
    },
    notARepository,
  );
}

/**
 * The phone's diff is the Host's `diff` document for one of the Mac review window's two working scopes. The phone's limits cut
 * the document on the Host, so a huge diff never crosses the tunnel. A branch scope without a base answers the Host's
 * `noBranchBase`.
 */
async function sessionDiff(context: CommandContext, sessionId: string, scope: "uncommitted" | "branch"): Promise<unknown> {
  return await askAboutRepository(context, sessionId, "diff", (facts) =>
    context.queryRepository(facts.root, { kind: "diff", scope: { kind: scope }, repository: facts.repository, limits: PHONE_DIFF_LIMITS }));
}

/** The commit scope of the Changes tab: one commit against its first parent, cut by the phone's limits like the other scopes. */
async function sessionCommitDiff(context: CommandContext, sessionId: string, hash: string): Promise<unknown> {
  return await askAboutRepository(context, sessionId, "diff", (facts) =>
    context.queryRepository(facts.root, { kind: "diff", scope: { kind: "commit", hash }, repository: facts.repository, limits: PHONE_DIFF_LIMITS }));
}

/** The Host's `commits` document for the current branch: the list the review window's timeline shows, newest first. */
async function sessionCommits(context: CommandContext, sessionId: string): Promise<unknown> {
  return await askAboutRepository(context, sessionId, "commits", (facts) =>
    context.queryRepository(facts.root, { kind: "commits", repository: facts.repository }));
}

/** The probe's answer as the facts every later question carries; `undefined` for a folder that is not a repository. */
function probeFacts(probe: unknown): { root: string; repository: { isGitRepository: true; baseRef?: string; baseCommit?: string } } | undefined {
  const record = (probe !== null && typeof probe === "object" ? probe : {}) as Record<string, unknown>;
  if (record.isGitRepository !== true || typeof record.root !== "string" || record.root === "") return undefined;
  return {
    root: record.root,
    repository: {
      isGitRepository: true,
      ...(typeof record.baseRef === "string" ? { baseRef: record.baseRef } : {}),
      ...(typeof record.baseCommit === "string" ? { baseCommit: record.baseCommit } : {}),
    },
  };
}

function isErrorDocument(document: unknown): boolean {
  return document !== null && typeof document === "object" && "error" in document;
}

/** An error document reduced to its code, whatever the question was; any other document is returned as it is. */
function withoutErrorMessage(document: unknown, kind: "summary" | "diff" | "commits" = "summary"): unknown {
  if (!isErrorDocument(document)) return document;
  const error = (document as { error?: { code?: unknown } }).error;
  return { kind, error: { code: typeof error?.code === "string" ? error.code : "gitFailed" } };
}

function rethrowAsRemote(error: unknown): never {
  if (error instanceof RemoteCommandError) throw error;
  if (error instanceof HubRequestError) throw new RemoteCommandError(remoteCodeForHubError(error.code), error.message);
  const message = error instanceof Error ? error.message : String(error);
  // The Host answers these when it cannot reach the daemon that would run the command: same as the Mac being away.
  if (error instanceof DaemonCommandError && (error.code === "primaryUnavailable" || error.code === "sessionOwnerUnavailable")) {
    throw new RemoteCommandError("macOffline", message);
  }
  const reason = error instanceof DaemonCommandError && error.code !== undefined && DAEMON_REASON_PATTERN.test(error.code) ? error.code : undefined;
  throw new RemoteCommandError(/timed out/i.test(message) ? "timeout" : "rejected", message, reason);
}

function remoteCodeForHubError(code: string): RemoteErrorCode {
  switch (code) {
    case "macOffline":
    case "macUnavailable":
      return "macOffline";
    case "timeout":
      return "timeout";
    case "notFound":
      return "notFound";
    case "invalid":
      return "invalid";
    default:
      return "rejected";
  }
}
