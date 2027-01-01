/**
 * Where a `RemoteCommand` goes (docs/remote-pwa-implementation.md 2.7).
 *
 * Session control is a thin wrapper around one daemon command, exactly the one
 * the HUD sends, so the phone and the Mac drive a session through the same
 * path. Only the main conversation is the app's and becomes a hub request; a new
 * Pickle and the archive are the Host's.
 *
 * The text is already built (uploads resolved) by the caller. A reply becomes a screenless context packet (a Pickle message) or a
 * field of the hub request (the main conversation), so the model reads it as `## Replying to` either way.
 */
import { randomUUID } from "node:crypto";
import { remoteReplyContext } from "../domain/remote-context.js";
import { textWithReplyQuote } from "../protocol-reply-reference.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import type { RemoteCommand } from "../remote/protocol.js";
import type { DaemonCommand } from "./daemon-link.js";

export type CommandPlan =
  | { target: "daemon"; sessionId: string; command: DaemonCommand; timeoutMs?: number }
  /** Main-conversation state the primary daemon owns and no session id addresses. */
  | { target: "primaryDaemon"; command: DaemonCommand; timeoutMs?: number }
  | { target: "hub"; request: HubRequest }
  /** Two steps: the Host creates the Pickle (the executor names it), then the owning daemon gets the text. */
  | { target: "pickleCreate"; cwd: string; text?: string; newWorktree?: boolean; dockGroupId?: string }
  /** The Host creates the copy (the executor names it); the copy's own child builds it from the source's stored record. */
  | { target: "pickleDuplicate"; sourceSessionId: string }
  /** `git push` / `git pull` in the room's own folder, run by the Host's repository service rather than a daemon. */
  | { target: "repositoryRemote"; sessionId: string; action: "push" | "pull" }
  /** This device's own push choice, kept by the gateway: nothing reaches the Mac. */
  | { target: "pushMute"; roomId: string; muted: boolean }
  /** Quick capture: the Host's mailbox takes the item itself (`addInboxItem`); no daemon and no model turn. */
  | { target: "inboxAdd"; command: Extract<RemoteCommand, { type: "inbox.add" }> };

export interface CommandPlanInput {
  command: RemoteCommand;
  /** Draft plus attachment paths, already merged by `submissionTextWithAttachments`. */
  text?: string;
}

/** The Host holds a restore while the Pickle's child starts (up to 40 s); the link's 10 s default would give up on a healthy one. */
const ARCHIVE_COMMAND_TIMEOUT_MS = 60_000;

/** The app waits 30 s for a deletion (`PickySessionArchiveCoordinator.delete`): the owner settles connected work first. */
const DELETE_COMMAND_TIMEOUT_MS = 30_000;

/** The Mac alarm card's snooze (`PickyAlarmStore.snoozeMinutes`), so "snooze" means the same on both. */
export const REMOTE_ALARM_SNOOZE_MINUTES = 5;

/** A rewind ends the turn in flight and rewrites the session file; the link's 10 s default is tight for a long session. */
export const REWIND_COMMAND_TIMEOUT_MS = 30_000;

type PlannerFor<Type extends RemoteCommand["type"]> = (
  command: Extract<RemoteCommand, { type: Type }>,
  text: string | undefined,
) => CommandPlan;

type CommandPlanners = { [Type in RemoteCommand["type"]]: PlannerFor<Type> };

/**
 * One entry per `RemoteCommand`. A table rather than a switch so adding a
 * command fails to compile until it is routed somewhere.
 */
const PLANNERS: CommandPlanners = {
  "session.send": (command, text) => daemon(command.sessionId, {
    type: command.kind,
    sessionId: command.sessionId,
    text: text ?? command.text,
    ...(command.replyTo && !(text ?? command.text).trimStart().startsWith("/") ? { context: remoteReplyContext(command.replyTo, `context-${randomUUID()}`, new Date()) } : {}),
  }),
  "session.schedule": (command, text) => daemon(command.sessionId, { type: "scheduleMessage", sessionId: command.sessionId, text: textWithReplyQuote(text ?? command.text, command.replyTo), delayMs: command.delayMs }),
  "session.abort": (command) => daemon(command.sessionId, { type: "abort", sessionId: command.sessionId, scope: command.scope }),
  "session.answer": (command) => daemon(command.sessionId, { type: "answerExtensionUi", sessionId: command.sessionId, requestId: command.requestId, value: command.value }),
  "session.queue.remove": (command) => daemon(command.sessionId, { type: "removeQueuedInput", sessionId: command.sessionId, itemId: command.itemId }),
  "session.queue.edit": (command, text) => daemon(command.sessionId, { type: "editQueuedFollowUp", sessionId: command.sessionId, itemId: command.itemId, text: text ?? command.text }),
  "session.queue.sendNow": (command) => daemon(command.sessionId, { type: "sendQueuedFollowUpNow", sessionId: command.sessionId, itemId: command.itemId }),
  "session.queue.clear": (command) => daemon(command.sessionId, { type: "clearQueue", sessionId: command.sessionId, kind: command.kind }),
  "session.scheduled.cancel": (command) => daemon(command.sessionId, { type: "cancelScheduledMessage", sessionId: command.sessionId, scheduledId: command.scheduledId }),
  "session.scheduled.sendNow": (command) => daemon(command.sessionId, { type: "sendScheduledMessageNow", sessionId: command.sessionId, scheduledId: command.scheduledId }),
  "session.scheduled.edit": (command, text) => daemon(command.sessionId, { type: "editScheduledMessage", sessionId: command.sessionId, scheduledId: command.scheduledId, text: text ?? command.text }),
  "session.setModel": (command) => daemon(command.sessionId, { type: "setSessionModel", sessionId: command.sessionId, provider: command.provider, modelId: command.modelId }),
  "session.setThinking": (command) => daemon(command.sessionId, { type: "setSessionThinkingLevel", sessionId: command.sessionId, thinkingLevel: command.thinkingLevel }),
  "session.setFast": (command) => daemon(command.sessionId, { type: "setSessionFastMode", sessionId: command.sessionId, enabled: command.enabled }),
  "session.setNotify": (command) => {
    switch (command.target) {
      case "main":
        return daemon(command.sessionId, { type: "setNotifyMainOnCompletion", sessionId: command.sessionId, enabled: command.enabled });
      case "macos":
        return daemon(command.sessionId, { type: "setNotifyMacOSOnCompletion", sessionId: command.sessionId, enabled: command.enabled });
      // The phone's switch says "marks unread"; the daemon's setting mutes the mark, so the meaning flips here and nowhere else.
      case "marksUnread":
        return daemon(command.sessionId, { type: "setMuteCompletionUnread", sessionId: command.sessionId, enabled: !command.enabled });
    }
  },
  // The command the app's title editor sends (`PickySessionViewModel.renameSession`).
  "session.rename": (command) => daemon(command.sessionId, { type: "renameSession", sessionId: command.sessionId, title: command.title }),
  "session.duplicate": (command) => ({ target: "pickleDuplicate", sourceSessionId: command.sessionId }),
  "session.delete": (command) => daemon(command.sessionId, { type: "deleteSession", sessionId: command.sessionId }, DELETE_COMMAND_TIMEOUT_MS),
  // The owning daemon keeps the unread mark (domain/session-unread.ts), as it does for the Mac.
  "session.markRead": (command) => daemon(command.sessionId, { type: "markSessionRead", sessionId: command.sessionId }),
  // No `archiveMode`: the owner takes the same path as the app's archive without a choice (it refuses with "archive_mode_required"
  // when work is running, and otherwise prepares with `requireQuiescence`). A restore starts the Pickle's child, which can take as
  // long as a creation (the Host holds the command for it).
  "session.archive": (command) => daemon(command.sessionId, { type: "setPickleArchived", sessionId: command.sessionId, archived: command.archived }, ARCHIVE_COMMAND_TIMEOUT_MS),
  "pickle.create": (command, text) => {
    const prompt = text ?? command.text;
    return {
      target: "pickleCreate",
      cwd: command.cwd,
      ...(prompt ? { text: prompt } : {}),
      ...(command.newWorktree === true ? { newWorktree: true } : {}),
      ...(command.dockGroupId ? { dockGroupId: command.dockGroupId } : {}),
    };
  },
  // The Host keeps the folder lists and answers these itself (`pickle-folders-protocol.ts`); no daemon sees them.
  "pickle.folder.pin": (command) => primaryDaemon({ type: command.pinned ? "pinPickleFolder" : "unpinPickleFolder", cwd: command.cwd }),
  "main.send": (command, text) => ({ target: "hub", request: { type: "main.send", text: text ?? command.text, ...(command.replyTo ? { replyTo: command.replyTo } : {}) } }),
  "main.abort": () => ({ target: "hub", request: { type: "main.abort" } }),
  "main.answer": (command) => ({ target: "hub", request: { type: "main.answer", requestId: command.requestId, value: command.value } }),
  // As Telegram's `/new`: the app's hub (or, with the app closed, the primary through the Host) resets the main conversation.
  "main.new": () => ({ target: "hub", request: { type: "main.new" } }),
  // The Host keeps the alarms and answers these itself (`host/session-relay-alarms.ts`), as for the Mac's alarm card.
  "alarm.dismiss": (command) => primaryDaemon({ type: "removeAlarm", alarmId: command.alarmId }),
  "alarm.snooze": (command) => primaryDaemon({ type: "snoozeAlarm", alarmId: command.alarmId, minutes: REMOTE_ALARM_SNOOZE_MINUTES }),
  "push.mute": (command) => ({ target: "pushMute", roomId: command.roomId, muted: command.muted }),
  "inbox.add": (command) => ({ target: "inboxAdd", command }),
  // Task control and the delegation answer are daemon state, not app state: the
  // primary daemon owns both, and routing them through the app would add a
  // desktop side effect the phone must not cause.
  "main.task.control": (command) => primaryDaemon({ type: "controlMainTask", taskId: command.taskId, action: command.action }),
  "main.delegation.resolve": (command) => primaryDaemon({ type: "resolveMainDelegation", decisionId: command.decisionId, choice: command.choice }),
  "session.gitRemote": (command) => ({ target: "repositoryRemote", sessionId: command.sessionId, action: command.action }),
  // The daemon interrupts a turn in flight first and answers once the conversation is cut, so the wait is longer than the default.
  "session.rewind": (command) => daemon(command.sessionId, { type: "rewindSession", sessionId: command.sessionId, entryId: command.entryId }, REWIND_COMMAND_TIMEOUT_MS),
  "session.rewindUndo": (command) => daemon(command.sessionId, { type: "undoRewind", sessionId: command.sessionId }, REWIND_COMMAND_TIMEOUT_MS),
};

export function planCommand({ command, text }: CommandPlanInput): CommandPlan {
  const planner = PLANNERS[command.type] as PlannerFor<RemoteCommand["type"]>;
  return planner(command, text);
}

/** The room a command belongs to, for `macOffline` gating and push suppression. */
export function roomIdForCommand(command: RemoteCommand): string | undefined {
  if ("sessionId" in command) return command.sessionId;
  if (command.type === "push.mute") return command.roomId;
  if (command.type.startsWith("main.")) return MAIN_ROOM_ID;
  return undefined;
}

function daemon(sessionId: string, command: DaemonCommand, timeoutMs?: number): CommandPlan {
  return { target: "daemon", sessionId, command, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
}

function primaryDaemon(command: DaemonCommand): CommandPlan {
  return { target: "primaryDaemon", command };
}
