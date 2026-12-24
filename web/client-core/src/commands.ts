/**
 * Every page command and the Host command it becomes. A row checks its arguments, sends at most one attempt of each Host
 * command, and says what came of it; what changed reaches the page through its topics. The session rows follow the Mac app and
 * `agentd/src/gateway/command-router.ts`, without what the gateway does because a phone is remote.
 */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { RepositoryAnswerAssembler, type RepositoryAnswer } from "@src/domain/repository/answer-assembler";
import { isNameSlashCommand, isNonSkillSlashCommand } from "@src/domain/slash-commands";
import { parseUserBashInput } from "@src/domain/user-bash-format";
import { CoreSettingsPatchSchema } from "@src/features/core-settings/schema";
import { neutralPickleContext, trimmedPickleFolder } from "@src/gateway/pickle-creation";
import { commandClass } from "@src/host/command-classes";
import { RepositoryQuerySchema } from "@src/host/repository-protocol";
import type { PickyContextPacket } from "@src/protocol";
import { ThinkingLevelSchema } from "@src/protocol-base";
import { PickyReplyReferenceSchema, textWithReplyQuote, type PickyReplyReference } from "@src/protocol-reply-reference";
import type { Dock } from "./fold/dock";
import { sessionList, sessionListPage } from "./fold/session-view";
import type { MainConversation } from "./fold/main-conversation";
import { metaOf, type HeldSession, type Sessions } from "./fold/sessions";
import { HostCommandError, HostNoAnswerError, HostNotConnectedError } from "./host/errors";
import type { HostClient, HostCommand, HostFrame } from "./host/host-client";
import { errorMessage, type Log } from "./log";
import type { NoticeDesk } from "./notices";
import type { CommandArgs, CommandFailure, CommandName, CommandOutcome, CommandValue, DraftState, SessionListItem, SessionListName } from "./page/protocol";
import { SESSION_SHARES } from "./topics/budget";
import { cutToFit, newest, readToken } from "./topics/newest";
import type { UiSelection } from "./ui-state";

export interface CommandContext {
  host: Pick<HostClient, "send" | "openStream" | "sendUnanswered">;
  sessions: Sessions;
  dock: Dock;
  main: MainConversation;
  ui: UiSelection;
  notices: NoticeDesk;
  isUnread(sessionId: string): boolean;
  /** Hides the dot now and tells the daemon. */
  markRead(sessionId: string): Promise<void>;
  warm(sessionId: string): void;
  draft(draftId: string): DraftState;
  setDraft(draftId: string, draft: DraftState): void;
  /**
   * For every command about a session. The Host holds one for up to 40 s while the Pickle's child starts or its lease moves
   * (`childStartingHoldMs`), so a shorter limit would call a message unknown that is about to be delivered.
   */
  sessionCommandMs: number;
  /** This client is creating the Pickle: until its first snapshot it is on its way, not missing. */
  expectSession(sessionId: string): void;
  isExpected(sessionId: string): boolean;
  /** The Host refused to create it. */
  dropExpected(sessionId: string): void;
  /** Resolves once the Pickle is in the projection, or with false after the time limit. */
  waitForSession(sessionId: string, timeoutMs: number): Promise<boolean>;
  /** State this client owns changed (`main`, `ui`): the next flush sends it. */
  touch(topic: "main" | "ui"): void;
  log: Log;
}

class CommandRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export const SESSION_COMMAND_TIMEOUT_MS = 60_000;
const MAIN_TIMEOUT_MS = 30_000;
/** How long a new Pickle has to show up before its first message is given up. */
const CREATED_SESSION_TIMEOUT_MS = 15_000;
const REPOSITORY_QUERY_TIMEOUT_MS = 60_000;
/** The Host ends git after 300 s. */
const REPOSITORY_REMOTE_TIMEOUT_MS = 330_000;
const MAX_TEXT_CHARS = 1_000_000;

const Id = z.string().min(1).max(500);
const Text = z.string().min(1).max(MAX_TEXT_CHARS);
const Folder = z.string().min(1).max(4_096);
const OnSession = z.object({ sessionId: Id });
const NewSessionId = z.string().regex(/^session-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "a new Pickle's id is session-<uuid>").optional();
const Placement = z.union([z.object({ kind: z.enum(["before", "after"]), anchorId: Id }), z.object({ kind: z.literal("end") })]);
const ListName = z.enum(Object.keys(SESSION_SHARES) as [SessionListName, ...SessionListName[]]);
const Nothing = z.strictObject({});
const Display = z.string().min(1).max(500).optional();

type Row<N extends CommandName> = {
  args: z.ZodType<CommandArgs<N>>;
  run(args: CommandArgs<N>, context: CommandContext, signal: AbortSignal): Promise<CommandValue<N>>;
};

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

function failureOf(error: unknown, name: CommandName, log: Log): CommandFailure {
  if (error instanceof HostNoAnswerError) return failure("noAnswer", error.message, true);
  if (error instanceof HostNotConnectedError) return failure("notConnected", error.message);
  if (error instanceof HostCommandError || error instanceof CommandRefusal) return failure(error.code, error.message);
  log("command failed", { name, error: errorMessage(error) });
  return failure("internal", errorMessage(error));
}

function sessionOrRefuse(context: CommandContext, sessionId: string): HeldSession {
  const session = context.sessions.get(sessionId);
  if (!session) throw new CommandRefusal("notFound", "This Pickle is not there any more.");
  return session;
}

function isArchived(session: HeldSession): boolean {
  return metaOf(session)?.archived === true;
}

/** An archived Pickle's child is never put to sleep, so only a restore may start one. */
async function sendToSession(context: CommandContext, command: HostCommand & { sessionId: string }, onLateAck?: () => void): Promise<null> {
  if (context.isExpected(command.sessionId)) await context.waitForSession(command.sessionId, CREATED_SESSION_TIMEOUT_MS);
  const session = sessionOrRefuse(context, command.sessionId);
  const restores = command.type === "setPickleArchived";
  if (isArchived(session) && commandClass(command) === "runtime" && !restores) throw new CommandRefusal("archived", "This Pickle is archived. Restore it first.");
  await context.host.send(command, { timeoutMs: context.sessionCommandMs, ...(onLateAck ? { onLateAck } : {}) });
  return null;
}

/**
 * A slash command other than a skill, and a `!` command, are acknowledged only when they have finished
 * (`PickyComposerAcknowledgementPolicy`): silence means that they run. A lost connection stays unknown.
 */
async function sendMessage(context: CommandContext, command: HostCommand & { sessionId: string; text: string }): Promise<null> {
  try {
    return await sendToSession(context, command);
  } catch (error) {
    const runsFirst = parseUserBashInput(command.text) !== undefined || isNonSkillSlashCommand(command.text);
    if (runsFirst && error instanceof HostNoAnswerError && error.reason === "timeout") return null;
    throw error;
  }
}

async function sendToHost(context: CommandContext, command: HostCommand, timeoutMs?: number): Promise<null> {
  await context.host.send(command, timeoutMs === undefined ? {} : { timeoutMs });
  return null;
}

function textContext(source: PickyContextPacket["source"], replyTo: PickyReplyReference | undefined, transcript?: string): PickyContextPacket {
  return {
    id: `context-${randomUUID()}`,
    source,
    capturedAt: new Date().toISOString(),
    ...(transcript === undefined ? {} : { transcript }),
    ...(replyTo ? { replyTo } : {}),
    screenshots: [],
    inkMarks: [],
    warnings: [],
  };
}

const ROWS: { [N in CommandName]: Row<N> } = {
  "session.send": {
    args: OnSession.extend({ kind: z.enum(["followUp", "steer"]), text: Text, replyTo: PickyReplyReferenceSchema.optional() }),
    run: ({ sessionId, kind, text, replyTo }, context) => {
      // `/name` is a label, not a message: sent as one it would start a sleeping Pickle's process.
      if (isNameSlashCommand(text)) return sendToSession(context, { type: "renameSession", sessionId, title: text.trimStart().slice("/name".length).trim() });
      const withReply = replyTo && !text.trimStart().startsWith("/");
      return sendMessage(context, { type: kind, sessionId, text, ...(withReply ? { context: textContext("text-follow-up", replyTo) } : {}) });
    },
  },
  "session.abort": {
    args: OnSession.extend({ scope: z.enum(["response", "all"]).optional() }),
    run: ({ sessionId, scope }, context) => sendToSession(context, { type: "abort", sessionId, ...(scope ? { scope } : {}) }),
  },
  "session.answer": {
    args: OnSession.extend({ requestId: Id, value: z.unknown().optional() }),
    run: (args, context) => sendToSession(context, { type: "answerExtensionUi", ...args }),
  },
  "session.rename": {
    args: OnSession.extend({ title: z.string() }),
    run: (args, context) => sendToSession(context, { type: "renameSession", ...args }),
  },
  "session.archive": {
    args: OnSession.extend({ mode: z.enum(["continue", "stopThenArchive"]).optional() }),
    run: ({ sessionId, mode }, context) =>
      sendToSession(context, { type: "setPickleArchived", sessionId, archived: true, ...(mode ? { archiveMode: mode } : {}) }),
  },
  "session.restore": {
    args: OnSession,
    run: ({ sessionId }, context) => sendToSession(context, { type: "setPickleArchived", sessionId, archived: false }),
  },
  "session.delete": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      if (!isArchived(sessionOrRefuse(context, sessionId))) throw new CommandRefusal("notArchived", "Only an archived Pickle can be deleted.");
      // The Host tells every client but the one that asked, so the acknowledgement counts whenever it comes.
      const remove = (): void => context.sessions.remove([sessionId]);
      await sendToSession(context, { type: "deleteSession", sessionId }, remove);
      remove();
      return null;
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
    args: OnSession.extend({ itemId: Id, text: Text, editToken: z.string().optional() }),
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
    args: OnSession.extend({ text: Text, delayMs: z.number().int().positive(), replyTo: PickyReplyReferenceSchema.optional() }),
    // A timed message keeps text only, so the reply travels as a quotation above it.
    run: ({ sessionId, text, delayMs, replyTo }, context) => sendToSession(context, { type: "scheduleMessage", sessionId, text: textWithReplyQuote(text, replyTo), delayMs }),
  },
  "session.scheduled.cancel": {
    args: OnSession.extend({ scheduledId: Id }),
    run: (args, context) => sendToSession(context, { type: "cancelScheduledMessage", ...args }),
  },
  "session.scheduled.edit": {
    args: OnSession.extend({ scheduledId: Id, text: Text, editToken: z.string().optional() }),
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
    args: z.object({ after: Id.optional(), limit: z.number().int().min(1).max(200).optional() }),
    run: async ({ after, limit = 100 }, context) => {
      const { version } = context.dock.state().archived;
      const page = context.dock.archivedPage(after, limit);
      if (!page) throw new CommandRefusal("notFound", "The archive changed. Read it from the start.");
      return { ...page, version };
    },
  },
  "pickle.create": {
    args: z.object({ sessionId: NewSessionId, cwd: Folder.optional(), text: Text.optional(), newWorktree: z.boolean().optional(), dockGroupId: Id.optional() }),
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
    args: z.object({ text: Text, replyTo: PickyReplyReferenceSchema.optional() }),
    run: async ({ text, replyTo }, context) => {
      const packet = textContext("text", replyTo, text);
      const undoStart = context.main.turnStarted();
      context.touch("main");
      try {
        await sendToHost(context, { type: "routeTask", context: packet }, MAIN_TIMEOUT_MS);
      } catch (error) {
        // Without an answer the turn may be running: its own events end it.
        if (!(error instanceof HostNoAnswerError)) {
          undoStart();
          context.touch("main");
        }
        throw error;
      }
      return { contextId: packet.id };
    },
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
      await sendToHost(context, { type: "abortMainAgent" }, MAIN_TIMEOUT_MS);
      // The daemon sends no event for a turn that was stopped.
      context.main.turnEnded();
      context.touch("main");
      return null;
    },
  },
  "main.answer": {
    args: z.object({ requestId: Id, value: z.unknown().optional() }),
    run: (args, context) => sendToHost(context, { type: "answerMainExtensionUi", ...args }, MAIN_TIMEOUT_MS),
  },
  "main.new": {
    args: Nothing,
    run: async (_args, context) => {
      await sendToHost(context, { type: "resetMainAgent" }, MAIN_TIMEOUT_MS);
      context.main.cleared();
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
  "repository.query": {
    args: z.object({ cwd: Folder.refine(isAbsolute, "the folder must be an absolute path"), query: RepositoryQuerySchema }),
    run: queryRepository,
  },
  "repository.remote": {
    args: z.object({ cwd: Folder.refine(isAbsolute, "the folder must be an absolute path"), action: z.enum(["push", "pull"]) }),
    // Never cancelled: a push cut halfway is worse than a result nobody reads.
    run: ({ cwd, action }, context) =>
      streamed(context, { type: "runRepositoryRemote", cwd, action }, REPOSITORY_REMOTE_TIMEOUT_MS, (frame) => {
        if (frame.type !== "repositoryRemoteResult") return undefined;
        return { exitCode: Number(frame.exitCode), output: String(frame.output) };
      }),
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
  "settings.updateCore": {
    args: z.object({ values: z.record(z.string(), z.unknown()) }),
    run: ({ values }, context) => {
      const patch = CoreSettingsPatchSchema.safeParse(values);
      if (!patch.success) throw new CommandRefusal("invalid", patch.error.issues[0]?.message ?? "invalid settings");
      return sendToHost(context, { type: "updateCoreSettings", value: patch.data });
    },
  },
  "draft.set": {
    args: z.object({
      draftId: Id,
      editorRevision: z.number().int().nonnegative(),
      text: z.string().max(MAX_TEXT_CHARS),
      attachments: z.array(z.string().min(1).max(4_096)).max(200).optional(),
      replyTo: PickyReplyReferenceSchema.nullable().optional(),
    }),
    run: async ({ draftId, editorRevision, text, attachments, replyTo }, context) => {
      const held = draftOrRefuse(context, draftId);
      if (held.editorRevision !== editorRevision) throw new CommandRefusal("staleDraft", "The draft was changed in another window.");
      const next = { text, attachments: attachments ?? held.attachments, replyTo: replyTo === undefined ? held.replyTo : replyTo, editorRevision: editorRevision + 1 };
      context.setDraft(draftId, next);
      // Typing says a message is coming.
      if (text !== "" && draftId !== MAIN_DRAFT_ID) context.warm(draftId);
      return { editorRevision: next.editorRevision };
    },
  },
  "draft.clear": {
    args: z.object({ draftId: Id }),
    run: async ({ draftId }, context) => {
      const held = draftOrRefuse(context, draftId);
      context.setDraft(draftId, { text: "", attachments: [], replyTo: null, editorRevision: held.editorRevision + 1 });
      return null;
    },
  },
};

export const MAIN_DRAFT_ID = "main";

function draftOrRefuse(context: CommandContext, draftId: string): DraftState {
  if (draftId !== MAIN_DRAFT_ID && !context.isExpected(draftId)) sessionOrRefuse(context, draftId);
  return context.draft(draftId);
}

function messagesOf(session: HeldSession) {
  return sessionList(session, "messages") ?? [];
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

/** Until the Host refuses it, or a complete list leaves it out, the Pickle is on its way. */
async function sendCreation(context: CommandContext, command: HostCommand & { sessionId: string }): Promise<void> {
  context.expectSession(command.sessionId);
  try {
    await context.host.send(command, { timeoutMs: context.sessionCommandMs });
  } catch (error) {
    if (!(error instanceof HostNoAnswerError)) context.dropExpected(command.sessionId);
    throw error;
  }
}

async function createPickle({ sessionId = `session-${randomUUID()}`, cwd, text, newWorktree, dockGroupId }: CommandArgs<"pickle.create">, context: CommandContext): Promise<CommandValue<"pickle.create">> {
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
  if (text === undefined) return { sessionId, firstMessage: "none" };
  try {
    if (!(await context.waitForSession(sessionId, CREATED_SESSION_TIMEOUT_MS))) throw new CommandRefusal("notFound", "The new Pickle did not appear in time. Its first message was not sent.");
    await sendMessage(context, { type: "followUp", sessionId, text });
    return { sessionId, firstMessage: "sent" };
  } catch (error) {
    return { sessionId, firstMessage: failureOf(error, "pickle.create", context.log) };
  }
}

async function queryRepository({ cwd, query }: CommandArgs<"repository.query">, context: CommandContext, signal: AbortSignal): Promise<CommandValue<"repository.query">> {
  const assembler = new RepositoryAnswerAssembler();
  const answer = await streamed(context, { type: "queryRepository", cwd, query }, REPOSITORY_QUERY_TIMEOUT_MS, (frame): RepositoryAnswer | undefined => {
    const { part, final, body, fingerprint } = frame;
    if (typeof part !== "number" || typeof final !== "boolean" || typeof body !== "string") throw new Error("A part of the repository's answer is unreadable.");
    return assembler.accept({ part, final, body, ...(typeof fingerprint === "string" ? { fingerprint } : {}) });
  }, signal);
  return { document: JSON.parse(answer.text) as unknown, fingerprint: answer.fingerprint };
}

/** Runs a command the Host answers with events. With a `signal` it is a query, which the Host is told to stop when nobody waits. */
function streamed<T>(context: CommandContext, command: HostCommand, timeoutMs: number, read: (frame: HostFrame) => T | undefined, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const end = (finish: () => void, options: { cancel: boolean }): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stream.close();
      if (options.cancel && signal) context.host.sendUnanswered({ type: "cancelRepositoryQuery", commandId: stream.id });
      finish();
    };
    const onAbort = (): void => end(() => reject(new CommandRefusal("cancelled", "The question was cancelled.")), { cancel: true });
    const stream = context.host.openStream(command, {
      onEvent: (frame) => {
        try {
          const value = read(frame);
          if (value !== undefined) end(() => resolve(value), { cancel: false });
        } catch (error) {
          end(() => reject(error as Error), { cancel: true });
        }
      },
      onFail: (error) => end(() => reject(error), { cancel: false }),
    });
    const timer = setTimeout(() => end(() => reject(new HostNoAnswerError("The repository did not answer in time.", "timeout")), { cancel: true }), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
