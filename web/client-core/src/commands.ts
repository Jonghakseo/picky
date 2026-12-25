/**
 * Every page command and the Host command it becomes. A row checks its arguments, sends at most one attempt of each Host
 * command, and says what came of it; what changed reaches the page through its topics. The session rows follow the Mac app and
 * `agentd/src/gateway/command-router.ts`, without what the gateway does because a phone is remote.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ARCHIVE_MODE_REQUIRED_MESSAGE, ARCHIVE_UNSUPPORTED_MESSAGE } from "@src/domain/archive-refusals";
import { isNameSlashCommand } from "@src/domain/slash-commands";
import { SPEECH_SECRET_ACCOUNTS } from "@src/features/app-settings/secret-accounts";
import { CORE_SETTING_KEYS, CoreSettingsPatchSchema } from "@src/features/core-settings/schema";
import { neutralPickleContext, trimmedPickleFolder } from "@src/gateway/pickle-creation";
import { submissionTextWithAttachments } from "@src/gateway/submission-text";
import type { PickyContextPacket } from "@src/protocol";
import { ThinkingLevelSchema } from "@src/protocol-base";
import { PickyReplyReferenceSchema, textWithReplyQuote, type PickyReplyReference } from "@src/protocol-reply-reference";
import { ACCOUNT_ROWS } from "./commands/accounts";
import { ATTENTION_ROWS } from "./commands/attention";
import { COMPOSER_ROWS } from "./commands/composer";
import {
  CommandRefusal, CREATED_SESSION_TIMEOUT_MS, EditedText, Folder, Id, isArchived, MAX_TEXT_CHARS, Nothing, OnSession, requireSetup, sendMessage, sendToHost, sendToSession,
  sessionOrRefuse, type CommandContext, type Row, type Rows,
} from "./commands/context";
import { DOCUMENT_ROWS } from "./commands/documents";
import { integrationRows } from "./commands/integrations";
import { MAILBOX_ROWS } from "./commands/mailbox";
import { MEETING_ROWS } from "./commands/meetings";
import { MEETING_SIDE_ROWS } from "./commands/meeting-side";
import { MAIN_AGENT_ROWS } from "./commands/main-agent";
import { MEMORY_ROWS } from "./commands/memory";
import { PLUGIN_ROWS } from "./commands/plugins";
import { REMOTE_ROWS } from "./commands/remote";
import { LINK_ICON_ROWS } from "./commands/link-icon";
import { FOLDER_EXIST_ROWS } from "./commands/folder-exist";
import { repositoryRows } from "./commands/repository";
import { CARD_ROWS } from "./commands/cards";
import { SHELL_COMMAND_ROWS } from "./commands/shell-command";
import { STATISTICS_ROWS } from "./commands/statistics";
import { SURROUNDINGS_ROWS } from "./commands/surroundings";
import { vaultItemsRows } from "./commands/vault-items";
import { voiceRows } from "./commands/voice";
import { workRows } from "./commands/work";
import { MAIN_DRAFT_ID } from "./drafts";
import { FileRefusal } from "./files";
import { sessionList, sessionListPage } from "./fold/session-view";
import { metaOf, type HeldSession } from "./fold/sessions";
import { sectionValue } from "@src/domain/session-projection-reducer";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "./host/errors";
import type { HostCommand } from "./host/host-client";
import { errorMessage, type Log } from "./log";
import type { CommandArgs, CommandFailure, CommandName, CommandOutcome, CommandValue, DraftState, MessageSubject, SessionListItem, SettingChange, SessionListName } from "./page/protocol";
import { SESSION_SHARES } from "./topics/budget";
import { cutToFit, newest, readToken } from "./topics/newest";

const MAIN_TIMEOUT_MS = 30_000;

const MessageText = z.string().max(MAX_TEXT_CHARS);
const Attachments = z.array(z.string().min(1).max(4_096)).max(200);
/** Text, files, or both. */
const Message = { text: MessageText, attachments: Attachments.optional() };
const Subject = z.object({ id: z.string().min(1).max(128), title: z.string() });
const NewSessionId = z.string().regex(/^session-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "a new Pickle's id is session-<uuid>").optional();
const Placement = z.union([z.object({ kind: z.enum(["before", "after"]), anchorId: Id }), z.object({ kind: z.literal("end") })]);
const ListName = z.enum(Object.keys(SESSION_SHARES) as [SessionListName, ...SessionListName[]]);
/** A setting, then a field, a display, or a display's group inside it. */
const SettingPath = z.array(z.string().min(1).max(500)).min(1).max(3);
const Display = z.string().min(1).max(500).optional();

/** The files go under the words as paths, as every client of the daemon sends them. The white space around a message goes. */
function messageText({ text, attachments = [] }: { text: string; attachments?: string[] }): string {
  const whole = submissionTextWithAttachments(text, attachments);
  if (whole === "") throw new CommandRefusal("invalid", "The message is empty.");
  return whole;
}

export async function runCommand(context: CommandContext, name: CommandName, args: unknown, signal: AbortSignal): Promise<CommandOutcome> {
  if (!Object.hasOwn(ROWS, name)) return { ok: false, error: failure("invalid", `There is no command "${name}".`) };
  const row = ROWS[name] as Row<CommandName>;
  const parsed = row.args.safeParse(args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: failure("invalid", `${name}: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "invalid"}`) };
  }
  try {
    return { ok: true, value: await row.run(parsed.data, context, signal) };
  } catch (error) {
    return { ok: false, error: failureOf(error, name, context.log) };
  }
}

function failure(code: string, message: string, uncertain = false): CommandFailure {
  return { code, message, uncertain };
}

function failureOf(error: unknown, name: CommandName, log?: Log): CommandFailure {
  if (error instanceof HostNoAnswerError) return { ...failure("noAnswer", error.message, true), noAnswer: error.reason };
  if (error instanceof HostNotConnectedError) return failure("notConnected", error.message);
  if (error instanceof HostCommandError || error instanceof CommandRefusal || error instanceof FileRefusal) return failure(error.code, error.message);
  log?.("command failed", { name, error: errorMessage(error) });
  return failure("internal", errorMessage(error));
}

type Subjects = { meeting?: MessageSubject; inboxItem?: MessageSubject };
/** `PickyMeetingReference` and `PickyInboxItemReference` cut a longer title. */
const subject = ({ id, title }: MessageSubject): MessageSubject => ({ id, title: title.slice(0, 200) });

function textContext(source: PickyContextPacket["source"], replyTo: PickyReplyReference | undefined, transcript?: string, { meeting, inboxItem }: Subjects = {}): PickyContextPacket {
  return {
    id: `context-${randomUUID()}`,
    source,
    capturedAt: new Date().toISOString(),
    ...(transcript === undefined ? {} : { transcript }),
    ...(replyTo ? { replyTo } : {}),
    ...(meeting ? { meeting: subject(meeting) } : {}),
    ...(inboxItem ? { inboxItem: subject(inboxItem) } : {}),
    screenshots: [],
    inkMarks: [],
    warnings: [],
  };
}

const ROWS: Rows<CommandName> = {
  ...COMPOSER_ROWS,
  ...workRows((error) => failureOf(error, "archive.deleteAll")),
  ...repositoryRows(),
  ...SURROUNDINGS_ROWS,
  ...voiceRows(sendMain),
  ...STATISTICS_ROWS,
  ...vaultItemsRows({ sendMain, createPickle }),
  ...MEETING_ROWS,
  ...MAILBOX_ROWS,
  ...PLUGIN_ROWS,
  ...integrationRows(createPickle),
  ...MEMORY_ROWS,
  ...MAIN_AGENT_ROWS,
  ...REMOTE_ROWS,
  ...DOCUMENT_ROWS,
  ...MEETING_SIDE_ROWS,
  ...ACCOUNT_ROWS,
  ...SHELL_COMMAND_ROWS,
  ...CARD_ROWS,
  ...LINK_ICON_ROWS,
  ...FOLDER_EXIST_ROWS,
  ...ATTENTION_ROWS,
  "session.send": {
    args: OnSession.extend({
      kind: z.enum(["followUp", "steer"]), ...Message, replyTo: PickyReplyReferenceSchema.optional(), inboxItem: Subject.optional(), reviewComments: z.number().int().min(1).max(10_000).optional(), aside: z.boolean().optional(),
    }),
    run: async ({ aside, ...message }, context) => {
      requireSetup(context);
      return await (aside ? sendWritten(message, context) : context.cards.whileSending(message.sessionId, () => sendWritten(message, context)));
    },
  },
  "session.answer": {
    args: OnSession.extend({ requestId: Id, value: z.unknown().optional() }),
    run: (args, context) => sendToSession(context, { type: "answerExtensionUi", ...args }),
  },
  "session.rename": {
    args: OnSession.extend({ title: z.string() }),
    run: (args, context) => {
      // Its owner is about to change; the name would go to a process that ends (`blocksInput`).
      if (context.restoring.has(args.sessionId) || context.deleting.has(args.sessionId)) throw new CommandRefusal("ownerUnavailable", "This Pickle is starting or stopping. Try again in a moment.");
      return sendToSession(context, { type: "renameSession", ...args });
    },
  },
  "session.archive": {
    args: OnSession.extend({ mode: z.enum(["continue", "stopThenArchive"]).optional() }),
    run: async ({ sessionId, mode }, context) => {
      // The newer choice: a restore that is still on its way no longer keeps it in the dock.
      if (context.restoring.delete(sessionId)) showMembership(context, sessionId);
      // Work that is tracked may keep the Pickle in the dock, so that one waits for the answer.
      const session = context.sessions.get(sessionId);
      const leaving = session && !tracksWork(session) ? { at: new Date().toISOString() } : undefined;
      if (leaving) {
        context.archiving.set(sessionId, leaving);
        showMembership(context, sessionId);
      }
      try {
        return await sendToSession(context, { type: "setPickleArchived", sessionId, archived: true, ...(mode ? { archiveMode: mode } : {}) });
      } catch (error) {
        throw archiveRefusal(error);
      } finally {
        if (leaving && context.archiving.get(sessionId) === leaving) {
          context.archiving.delete(sessionId);
          showMembership(context, sessionId);
        }
      }
    },
  },
  "session.restore": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      const restored = sendToSession(context, { type: "setPickleArchived", sessionId, archived: false });
      context.archiving.delete(sessionId);
      context.restoring.set(sessionId, restored);
      showMembership(context, sessionId);
      try {
        return await restored;
      } finally {
        if (context.restoring.get(sessionId) === restored) {
          context.restoring.delete(sessionId);
          showMembership(context, sessionId);
        }
      }
    },
  },
  "session.markRead": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      sessionOrRefuse(context, sessionId);
      await context.markRead(sessionId);
      return null;
    },
  },
  "session.warm": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      context.warm(sessionId);
      return null;
    },
  },
  "session.setModel": {
    args: OnSession.extend({ provider: Id, modelId: Id }),
    run: (args, context) => sendToSession(context, { type: "setSessionModel", ...args }),
  },
  "session.setThinking": {
    args: OnSession.extend({ level: ThinkingLevelSchema }),
    run: ({ sessionId, level }, context) => sendToSession(context, { type: "setSessionThinkingLevel", sessionId, thinkingLevel: level }),
  },
  "session.setFast": {
    args: OnSession.extend({ enabled: z.boolean() }),
    run: (args, context) => sendToSession(context, { type: "setSessionFastMode", ...args }),
  },
  "session.setNotify": {
    args: OnSession.extend({ channel: z.enum(["main", "system", "marksUnread"]), enabled: z.boolean() }),
    run: ({ sessionId, channel, enabled }, context) => {
      // The daemon stores "mute the mark", the switch says "marks unread": the meaning turns around here only.
      if (channel === "marksUnread") return sendToSession(context, { type: "setMuteCompletionUnread", sessionId, enabled: !enabled });
      return sendToSession(context, { type: channel === "main" ? "setNotifyMainOnCompletion" : "setNotifyMacOSOnCompletion", sessionId, enabled });
    },
  },
  "session.queue.remove": {
    args: OnSession.extend({ itemId: Id }),
    run: (args, context) => sendToSession(context, { type: "removeQueuedInput", ...args }),
  },
  "session.queue.edit": {
    args: OnSession.extend({ itemId: Id, text: EditedText, editToken: z.string().optional() }),
    run: async ({ editToken, ...args }, context) => {
      requireWholeRead(context, args.sessionId, ["followUps", "steers", "held"], args.itemId, editToken);
      return await sendToSession(context, { type: "editQueuedFollowUp", ...args });
    },
  },
  "session.queue.sendNow": {
    args: OnSession.extend({ itemId: Id }),
    run: (args, context) => sendToSession(context, { type: "sendQueuedFollowUpNow", ...args }),
  },
  "session.queue.clear": {
    args: OnSession.extend({ kind: z.enum(["steering", "followUp", "all"]) }),
    run: (args, context) => sendToSession(context, { type: "clearQueue", ...args }),
  },
  "session.schedule": {
    args: OnSession.extend({ ...Message, delayMs: z.number().int().positive(), replyTo: PickyReplyReferenceSchema.optional() }),
    // A timed message keeps text only, so the reply travels as a quotation above it.
    run: async ({ sessionId, delayMs, replyTo, ...message }, context) => {
      requireSetup(context);
      return await context.cards.whileSending(sessionId, () => sendToSession(context, { type: "scheduleMessage", sessionId, text: textWithReplyQuote(messageText(message), replyTo), delayMs }));
    },
  },
  "session.scheduled.cancel": {
    args: OnSession.extend({ scheduledId: Id }),
    run: (args, context) => sendToSession(context, { type: "cancelScheduledMessage", ...args }),
  },
  "session.scheduled.edit": {
    args: OnSession.extend({ scheduledId: Id, text: EditedText, editToken: z.string().optional() }),
    run: async ({ editToken, ...args }, context) => {
      requireWholeRead(context, args.sessionId, ["scheduled"], args.scheduledId, editToken);
      return await sendToSession(context, { type: "editScheduledMessage", ...args });
    },
  },
  "session.scheduled.sendNow": {
    args: OnSession.extend({ scheduledId: Id }),
    run: (args, context) => sendToSession(context, { type: "sendScheduledMessageNow", ...args }),
  },
  "session.messages": {
    args: OnSession.extend({ before: Id.optional() }),
    run: async ({ sessionId, before }, context) => {
      const messages = messagesOf(sessionOrRefuse(context, sessionId));
      const end = before === undefined ? messages.length : messages.findIndex(({ id }) => id === before);
      if (end < 0) throw new CommandRefusal("notFound", "This message is not in the conversation any more.");
      const page = newest(messages, SESSION_SHARES.messages, end);
      return { messages: page.items, older: page.older };
    },
  },
  "session.message": {
    args: OnSession.extend({ messageId: Id }),
    run: async ({ sessionId, messageId }, context) => {
      const message = messagesOf(sessionOrRefuse(context, sessionId)).find(({ id }) => id === messageId);
      if (!message) throw new CommandRefusal("notFound", "This message is not in the conversation any more.");
      return message;
    },
  },
  "session.item": {
    args: OnSession.extend({ list: ListName, fullHash: z.string().min(1) }),
    run: async ({ sessionId, list, fullHash }, context) => {
      const items: readonly SessionListItem[] = sessionList(sessionOrRefuse(context, sessionId), list) ?? [];
      const item = items.find((candidate) => cutToFit(candidate, SESSION_SHARES[list].itemBytes).fullHash === fullHash);
      if (!item) throw new CommandRefusal("notFound", "This item changed or is gone.");
      return { item, editToken: readToken(item) };
    },
  },
  "session.items": {
    args: OnSession.extend({ list: ListName, before: z.number().int().nonnegative() }),
    run: async ({ sessionId, list, before }, context) => {
      const page = sessionListPage(sessionOrRefuse(context, sessionId), list, before);
      if (!page) throw new CommandRefusal("notFound", "The Host left this list out.");
      return page;
    },
  },
  "session.finalAnswer": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      const text = metaOf(sessionOrRefuse(context, sessionId))?.finalAnswer;
      if (text === undefined) throw new CommandRefusal("notFound", "This Pickle has no final answer.");
      return { text };
    },
  },
  "archive.list": {
    args: z.object({ after: Id.optional(), limit: z.number().int().min(1).max(200).optional(), query: z.string().max(1_000).optional() }),
    run: async ({ after, limit = 100, query }, context) => {
      const { version } = context.dock.state().archived;
      const page = context.dock.archivedPage(after, limit, query);
      if (!page) throw new CommandRefusal("notFound", "The archive changed. Read it from the start.");
      return { ...page, version };
    },
  },
  "pickle.create": {
    args: z.object({ sessionId: NewSessionId, cwd: Folder.optional(), text: MessageText.optional(), attachments: Attachments.optional(), newWorktree: z.boolean().optional(), dockGroupId: Id.optional() }),
    run: createPickle,
  },
  "pickle.duplicate": {
    args: OnSession.extend({ newSessionId: NewSessionId }),
    run: async ({ sessionId: sourceSessionId, newSessionId }, context) => {
      sessionOrRefuse(context, sourceSessionId);
      const sessionId = newSessionId ?? `session-${randomUUID()}`;
      await sendCreation(context, { type: "duplicatePickleSession", sessionId, sourceSessionId });
      return { sessionId };
    },
  },
  "dock.createGroup": {
    args: z.object({ groupId: Id, name: z.string().optional(), memberIds: z.array(Id).optional(), colorRaw: z.number().int().optional() }),
    run: ({ memberIds, ...group }, context) => sendToHost(context, { type: "createDockGroup", ...group, ...(memberIds ? { memberSessionIds: memberIds } : {}) }),
  },
  "dock.renameGroup": {
    args: z.object({ groupId: Id, name: z.string() }),
    run: (args, context) => sendToHost(context, { type: "renameDockGroup", ...args }),
  },
  "dock.setGroupColor": {
    args: z.object({ groupId: Id, colorRaw: z.number().int() }),
    run: (args, context) => sendToHost(context, { type: "setDockGroupColor", ...args }),
  },
  "dock.setGroupCollapsed": {
    args: z.object({ groupId: Id, isCollapsed: z.boolean() }),
    run: (args, context) => sendToHost(context, { type: "setDockGroupCollapsedDefault", ...args }),
  },
  "dock.removeGroup": {
    args: z.object({ groupId: Id }),
    run: (args, context) => sendToHost(context, { type: "removeDockGroup", ...args }),
  },
  "dock.addToGroup": {
    args: z.object({ groupId: Id, sessionIds: z.array(Id).min(1) }),
    run: (args, context) => sendToHost(context, { type: "addDockGroupMembers", ...args }),
  },
  "dock.removeFromGroups": {
    args: z.object({ sessionIds: z.array(Id).min(1) }),
    run: (args, context) => sendToHost(context, { type: "removeDockGroupMembers", ...args }),
  },
  "dock.moveSession": {
    args: OnSession.extend({ groupId: Id.optional(), placement: Placement }),
    run: ({ sessionId, groupId, placement }, context) =>
      sendToHost(context, { type: "moveDockSession", sessionId, destination: groupId ? { kind: "group", groupId, placement } : { kind: "topLevel", placement } }),
  },
  "dock.moveGroup": {
    args: z.object({ groupId: Id, placement: Placement }),
    run: (args, context) => sendToHost(context, { type: "moveDockGroup", ...args }),
  },
  "folders.pin": { args: z.object({ cwd: Folder }), run: (args, context) => sendToHost(context, { type: "pinPickleFolder", ...args }) },
  "folders.unpin": { args: z.object({ cwd: Folder }), run: (args, context) => sendToHost(context, { type: "unpinPickleFolder", ...args }) },
  "folders.reorderPinned": { args: z.object({ cwds: z.array(Folder) }), run: (args, context) => sendToHost(context, { type: "reorderPinnedPickleFolders", ...args }) },
  "folders.removeRecent": { args: z.object({ cwd: Folder }), run: (args, context) => sendToHost(context, { type: "removeRecentPickleFolder", ...args }) },
  "folders.forgetFrequent": { args: z.object({ cwd: Folder }), run: (args, context) => sendToHost(context, { type: "forgetFrequentPickleFolder", ...args }) },
  "main.send": {
    args: z.object({ ...Message, replyTo: PickyReplyReferenceSchema.optional(), meeting: Subject.optional(), inboxItem: Subject.optional() }),
    run: (args, context) => sendMain(args, context),
  },
  "main.message": {
    args: z.object({ messageId: Id }),
    run: async ({ messageId }, context) => {
      const message = context.main.message(messageId);
      if (!message) throw new CommandRefusal("notFound", "This message is not in the conversation any more.");
      return message;
    },
  },
  "main.abort": {
    args: Nothing,
    run: async (_args, context) => {
      // It has a sentence to silence and a request to the daemon of its own.
      if (context.voice.running) context.voice.running.stopTurn();
      else await sendToHost(context, { type: "abortMainAgent" }, MAIN_TIMEOUT_MS);
      context.onboarding.typed.stopped();
      // The daemon sends no event for a turn that was stopped.
      context.main.turnEnded();
      context.touch("main");
      return null;
    },
  },
  "main.answer": {
    args: z.object({ requestId: Id, value: z.unknown().optional() }),
    run: async (args, context) => {
      if (context.main.questions.answerOwn(args.requestId, args.value)) return null;
      await sendToHost(context, { type: "answerMainExtensionUi", ...args }, MAIN_TIMEOUT_MS);
      context.main.questions.settled(args.requestId);
      context.touch("main");
      return null;
    },
  },
  "main.new": {
    args: Nothing,
    run: async (_args, context) => {
      await sendToHost(context, { type: "resetMainAgent" }, MAIN_TIMEOUT_MS);
      context.main.cleared();
      context.voice.running?.conversationReset();
      context.touch("main");
      return null;
    },
  },
  "main.controlTask": {
    args: z.object({ taskId: Id, action: z.enum(["stop", "resume"]) }),
    run: (args, context) => sendToHost(context, { type: "controlMainTask", ...args }),
  },
  "main.resolveDelegation": {
    args: z.object({ decisionId: Id, choice: z.enum(["pickle", "task", "cancel"]) }),
    run: (args, context) => sendToHost(context, { type: "resolveMainDelegation", ...args }),
  },
  "ui.select": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      requireActive(context, sessionId);
      context.ui.select(sessionId);
      context.touch("ui");
      return null;
    },
  },
  "ui.openCard": {
    args: OnSession.extend({ display: Display }),
    run: async ({ sessionId, display }, context) => {
      openCard(context, sessionId, display);
      return null;
    },
  },
  "ui.closeCard": {
    args: OnSession.extend({ display: Display }),
    run: async ({ sessionId, display }, context) => {
      context.ui.closeCard(sessionId, display);
      context.touch("ui");
      return null;
    },
  },
  "ui.openNextUnread": {
    args: z.object({ display: Display }),
    run: async ({ display }, context) => {
      const sessionId = context.ui.nextUnread(context.dock.order(), context.isUnread);
      if (sessionId) openCard(context, sessionId, display);
      return { sessionId: sessionId ?? null };
    },
  },
  "ui.toggleArmed": {
    args: OnSession.extend({ sticky: z.boolean() }),
    run: async ({ sessionId, sticky }, context) => {
      requireActive(context, sessionId);
      context.ui.toggleArmed(sessionId, sticky);
      context.touch("ui");
      return null;
    },
  },
  "ui.consumeArmed": {
    args: z.object({ revision: z.number().int() }),
    run: async ({ revision }, context) => {
      context.ui.consumeArmed(revision);
      context.touch("ui");
      return null;
    },
  },
  "ui.acknowledgeNotice": {
    args: z.object({ completionId: Id }),
    run: async ({ completionId }, context) => {
      context.notices.acknowledge(completionId);
      return null;
    },
  },
  "ui.dismissNotice": {
    args: z.object({ completionId: Id }),
    run: async ({ completionId }, context) => {
      context.notices.dismiss(completionId);
      context.touch("ui");
      return null;
    },
  },
  "settings.change": {
    args: z.object({
      changes: z.array(z.union([
        z.strictObject({ path: SettingPath, remove: z.literal(true) }),
        z.strictObject({ path: SettingPath, value: z.unknown() }),
      ])).min(1).max(100),
    }),
    run: (args, context) => context.settings.save(changeSettings(args, context)),
  },
  "settings.storeKey": {
    args: z.object({ account: z.enum(SPEECH_SECRET_ACCOUNTS), key: z.string().max(2_000) }),
    run: ({ account, key }, context) => context.settings.save(sendToHost(context, { type: "writeAppSecret", account, value: key })),
  },
  "settings.updateCore": {
    args: z.object({ values: z.record(z.string(), z.unknown()) }),
    run: ({ values }, context) => {
      const patch = CoreSettingsPatchSchema.safeParse(values);
      if (!patch.success) throw new CommandRefusal("invalid", patch.error.issues[0]?.message ?? "invalid settings");
      return context.settings.save(sendToHost(context, { type: "updateCoreSettings", value: patch.data }));
    },
  },
  "draft.set": {
    args: z.object({
      draftId: Id,
      editorRevision: z.number().int().nonnegative(),
      text: z.string().max(MAX_TEXT_CHARS),
      attachments: Attachments.optional(),
      replyTo: PickyReplyReferenceSchema.nullable().optional(),
    }),
    run: async ({ draftId, editorRevision, text, attachments, replyTo }, context) => {
      const held = draftOrRefuse(context, draftId);
      if (held.editorRevision !== editorRevision) throw new CommandRefusal("staleDraft", "The draft was changed in another window.");
      const next = { text, attachments: attachments ?? held.attachments, replyTo: replyTo === undefined ? held.replyTo : replyTo, editorRevision: editorRevision + 1 };
      context.drafts.set(draftId, next);
      // Typing says a message is coming.
      if (text !== "" && draftId !== MAIN_DRAFT_ID) context.warm(draftId);
      return { editorRevision: next.editorRevision };
    },
  },
  "draft.clear": {
    args: z.object({ draftId: Id }),
    run: async ({ draftId }, context) => {
      const held = draftOrRefuse(context, draftId);
      context.drafts.set(draftId, { text: "", attachments: [], replyTo: null, editorRevision: held.editorRevision + 1 });
      return null;
    },
  },
};

async function sendWritten({ sessionId, kind, replyTo, inboxItem, reviewComments, ...message }: Omit<CommandArgs<"session.send">, "aside">, context: CommandContext): Promise<null> {
  const text = messageText(message);
  // `/name` is a label, not a message: sent as one it would start a sleeping Pickle's process.
  if (isNameSlashCommand(text)) return await sendToSession(context, { type: "renameSession", sessionId, title: text.trimStart().slice("/name".length).trim() });
  const withContext = (replyTo || inboxItem) && !text.trimStart().startsWith("/");
  await sendMessage(context, { type: kind, sessionId, text, ...(withContext ? { context: textContext("text-follow-up", replyTo, undefined, inboxItem ? { inboxItem } : {}) } : {}) });
  // The user is with this Pickle now, wherever the message was written.
  if (isActive(context, sessionId)) {
    context.ui.select(sessionId);
    context.touch("ui");
  }
  if (reviewComments !== undefined) context.hubRecords.activity.record("reviewComment", reviewComments);
  return null;
}

/** Whether the Pickle is in the dock or the archive changed without a word of the Host. */
function showMembership(context: CommandContext, sessionId: string): void {
  context.touch("dock");
  context.touch(`session/${sessionId}`);
}

/** `hasAsyncTracking` */
function tracksWork(session: HeldSession): boolean {
  const [meta, { sections }] = [metaOf(session), session.state];
  return meta?.asyncWorkSummary !== undefined || meta?.agentCycle !== undefined || sectionValue(sections.asyncTaskDetail) !== undefined || sectionValue(sections.asyncControl) !== undefined;
}

function draftOrRefuse(context: CommandContext, draftId: string): DraftState {
  if (draftId !== MAIN_DRAFT_ID && !context.isExpected(draftId)) sessionOrRefuse(context, draftId);
  return context.drafts.get(draftId);
}

function messagesOf(session: HeldSession) {
  return sessionList(session, "messages") ?? [];
}

/** The daemon's settings and the Host's go to their owners; each is saved as a whole, the daemon's first. */
async function changeSettings({ changes }: CommandArgs<"settings.change">, context: CommandContext): Promise<null> {
  const isCore = ({ path: [name] }: SettingChange): boolean => (CORE_SETTING_KEYS as readonly string[]).includes(name!);
  const core = changes.filter(isCore);
  const app = changes.filter((change) => !isCore(change));
  if (core.length > 0) {
    if (core.some((change) => !("value" in change) || change.path.length !== 1)) throw new CommandRefusal("invalid", "This setting is changed as a whole.");
    const values = Object.fromEntries(core.map((change) => [change.path[0], "value" in change ? change.value : undefined]));
    const patch = CoreSettingsPatchSchema.safeParse(values);
    if (!patch.success) throw new CommandRefusal("invalid", patch.error.issues[0]?.message ?? "invalid settings");
    await context.delivery.change("core", Object.entries(patch.data).map(([key, value]) => ({ path: [key], value })));
  }
  if (app.length > 0) await context.delivery.change("app", app);
  return null;
}

/** An edit replaces the whole text, so a page that was shown a cut item has to have read all of it, in the version held now. */
function requireWholeRead(context: CommandContext, sessionId: string, lists: Array<"steers" | "followUps" | "held" | "scheduled">, itemId: string, editToken: string | undefined): void {
  const session = sessionOrRefuse(context, sessionId);
  for (const list of lists) {
    const item = sessionList(session, list)?.find(({ id }) => id === itemId);
    if (item && cutToFit(item, SESSION_SHARES[list].itemBytes).cut && editToken !== readToken(item)) {
      throw new CommandRefusal("cutItem", "This message was not read in full. Open it again before you change it.");
    }
  }
}

/** The daemon has one code for every refusal of an archive; two of its texts, which the CLI prints, are choices of the user's. */
function archiveRefusal(error: unknown): unknown {
  if (!(error instanceof HostCommandError)) return error;
  if (error.message === ARCHIVE_MODE_REQUIRED_MESSAGE) return new CommandRefusal("archive_mode_required", error.message);
  if (error.message === ARCHIVE_UNSUPPORTED_MESSAGE) return new CommandRefusal("unsupported", error.message);
  return error;
}

function isActive(context: CommandContext, sessionId: string): boolean {
  const session = context.sessions.get(sessionId);
  return session !== undefined && !isArchived(session);
}

function requireActive(context: CommandContext, sessionId: string): void {
  if (isArchived(sessionOrRefuse(context, sessionId))) throw new CommandRefusal("archived", "This Pickle is archived. Restore it first.");
}

function openCard(context: CommandContext, sessionId: string, display: string | undefined): void {
  context.ui.openCard(sessionId, { ...(display ? { display } : {}), active: isActive(context, sessionId) });
  context.touch("ui");
}

/** `shownAs`: the line the conversation shows in the place of a text Picky wrote for the agent. */
async function sendMain({ replyTo, meeting, inboxItem, ...message }: CommandArgs<"main.send">, context: CommandContext, shownAs?: string): Promise<CommandValue<"main.send">> {
  requireSetup(context);
  const plain = textContext("text", replyTo, messageText(message), { ...(meeting ? { meeting } : {}), ...(inboxItem ? { inboxItem } : {}) });
  const packet = shownAs === undefined ? plain : { ...plain, displayTranscript: shownAs };
  const { typed } = context.onboarding;
  typed.began(packet.id);
  typed.captured(packet.id, packet.id);
  const undoStart = context.main.turnStarted();
  context.touch("main");
  try {
    await sendToHost(context, { type: "routeTask", context: packet }, MAIN_TIMEOUT_MS);
    typed.accepted(packet.id);
  } catch (error) {
    // Without an answer the turn may be running: its own events end it.
    if (!(error instanceof HostNoAnswerError)) {
      typed.failed(packet.id, errorMessage(error));
      undoStart();
      context.touch("main");
    }
    throw error;
  }
  return { contextId: packet.id };
}

/** Until the Host refuses it, or a complete list leaves it out, the Pickle is on its way. */
async function sendCreation(context: CommandContext, command: HostCommand & { sessionId: string }): Promise<void> {
  context.expectSession(command.sessionId);
  try {
    await context.host.send(command, { timeoutMs: context.sessionCommandMs });
  } catch (error) {
    if (!(error instanceof HostNoAnswerError)) context.dropExpected(command.sessionId);
    // The answer was lost, and the Pickle is there: it was created.
    else if (context.sessions.get(command.sessionId)) return;
    throw error;
  }
}

async function createPickle({ sessionId = `session-${randomUUID()}`, cwd, text = "", attachments, newWorktree, dockGroupId }: CommandArgs<"pickle.create">, context: CommandContext): Promise<CommandValue<"pickle.create">> {
  const folder = trimmedPickleFolder(cwd ?? "");
  await sendCreation(context, {
    type: "createEmptyPickleSession",
    sessionId,
    context: neutralPickleContext(sessionId, folder, new Date()),
    ...(newWorktree ? { newWorktree } : {}),
    ...(dockGroupId ? { dockGroupId } : {}),
  });
  if (folder) {
    context.host.send({ type: "recordPickleFolder", cwd: folder }).catch((error: unknown) => context.log("recording the folder failed", { error: errorMessage(error) }));
  }
  if (text === "" && !attachments?.length) return { sessionId, firstMessage: "none" };
  try {
    if (!(await context.waitForSession(sessionId, CREATED_SESSION_TIMEOUT_MS))) throw new CommandRefusal("notFound", "The new Pickle did not appear in time. Its first message was not sent.");
    await sendMessage(context, { type: "followUp", sessionId, text: messageText({ text, ...(attachments ? { attachments } : {}) }) });
    return { sessionId, firstMessage: "sent" };
  } catch (error) {
    return { sessionId, firstMessage: failureOf(error, "pickle.create", context.log) };
  }
}
