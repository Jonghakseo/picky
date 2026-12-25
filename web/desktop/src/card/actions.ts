/**
 * What the conversation room asks for, as client-core commands. The room speaks the phone gateway's command names
 * (web/ui/src/room/contract.ts); this is the one place that translates them.
 */
import type { PickySessionMessage } from "@src/protocol";
import type { RemoteCommand, RemoteError, RemoteErrorCode, RemoteQuery } from "@src/remote/protocol";
import type { RoomActions, RoomCommandResult } from "@ui/room/contract";
import type { CommandArgs, CommandFailure, CommandName, CommandOutcome, DraftState } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";
import { showsPendingBubble } from "@ui/room/policy/pending-send";
import type { CardFiles } from "./files";
import type { SendDesk } from "./send-desk";
import { sendFailureText } from "./send-failure";
import { roomQuery, type ToolList } from "./queries";

const UNSUPPORTED: { ok: false; error: RemoteError } = { ok: false, error: { code: "unsupported", message: "This page cannot do that yet." } };

/** The composer is disabled while a message is on its way, so nothing is lost by saying no. */
const BUSY: RoomCommandResult = { ok: false, error: { code: "rejected", message: "Another message is on its way." } };
const ACTIONS: Readonly<Partial<Record<RemoteCommand["type"], "duplicate" | "rewind" | "undoRewind">>> = { "session.duplicate": "duplicate", "session.rewind": "rewind", "session.rewindUndo": "undoRewind" };

const ERROR_CODES: Readonly<Record<string, RemoteErrorCode>> = {
  notConnected: "macOffline",
  noAnswer: "timeout",
  invalid: "invalid",
  notFound: "notFound",
  internal: "internal",
};

/** The Host's own refusal code goes along as `reason`: the room words it. */
export function roomError(failure: CommandFailure): RemoteError {
  const code = ERROR_CODES[failure.code];
  return code ? { code, message: failure.message } : { code: "rejected", message: failure.message, reason: failure.code };
}

type PageCommand = { [N in CommandName]: { name: N; args: CommandArgs<N> } }[CommandName];

const call = <N extends CommandName>(name: N, args: CommandArgs<N>): PageCommand => ({ name, args }) as PageCommand;

/** Undefined for what client-core has no command for: attachments, and what is the phone's own. */
export function pageCommand(command: RemoteCommand): PageCommand | undefined {
  switch (command.type) {
    case "session.send": {
      const { sessionId, text, kind, replyTo } = command;
      return call("session.send", { sessionId, text, kind, ...(replyTo ? { replyTo } : {}) });
    }
    case "session.schedule": {
      const { sessionId, text, delayMs, replyTo } = command;
      return call("session.schedule", { sessionId, text, delayMs, ...(replyTo ? { replyTo } : {}) });
    }
    case "session.abort": return call("session.abort", { sessionId: command.sessionId, scope: command.scope });
    case "session.answer": return call("session.answer", { sessionId: command.sessionId, requestId: command.requestId, value: command.value });
    case "session.queue.remove": return call("session.queue.remove", { sessionId: command.sessionId, itemId: command.itemId });
    case "session.queue.edit": return call("session.queue.edit", { sessionId: command.sessionId, itemId: command.itemId, text: command.text });
    case "session.queue.sendNow": return call("session.queue.sendNow", { sessionId: command.sessionId, itemId: command.itemId });
    case "session.queue.clear": return call("session.queue.clear", { sessionId: command.sessionId, kind: command.kind });
    case "session.scheduled.cancel": return call("session.scheduled.cancel", { sessionId: command.sessionId, scheduledId: command.scheduledId });
    case "session.scheduled.sendNow": return call("session.scheduled.sendNow", { sessionId: command.sessionId, scheduledId: command.scheduledId });
    case "session.scheduled.edit": return call("session.scheduled.edit", { sessionId: command.sessionId, scheduledId: command.scheduledId, text: command.text });
    case "session.setModel": return call("session.setModel", { sessionId: command.sessionId, provider: command.provider, modelId: command.modelId });
    case "session.setThinking": return call("session.setThinking", { sessionId: command.sessionId, level: command.thinkingLevel });
    case "session.setFast": return call("session.setFast", { sessionId: command.sessionId, enabled: command.enabled });
    case "session.setNotify":
      return call("session.setNotify", { sessionId: command.sessionId, channel: command.target === "macos" ? "system" : command.target, enabled: command.enabled });
    case "session.rename": return call("session.rename", { sessionId: command.sessionId, title: command.title });
    case "session.duplicate": return call("pickle.duplicate", { sessionId: command.sessionId });
    case "session.delete": return call("session.delete", { sessionId: command.sessionId });
    case "session.rewind": return call("session.rewind", { sessionId: command.sessionId, entryId: command.entryId });
    case "session.rewindUndo": return call("session.rewindUndo", { sessionId: command.sessionId });
    case "session.markRead": return call("session.markRead", { sessionId: command.sessionId });
    default: return undefined;
  }
}

/** The edit of a message that arrived cut is taken only from a page that read all of it. */
function withEditToken(command: PageCommand | undefined, tokenOf: CardHost["editToken"]): PageCommand | undefined {
  if (command?.name !== "session.queue.edit" && command?.name !== "session.scheduled.edit") return command;
  const editToken = tokenOf(command.name === "session.queue.edit" ? command.args.itemId : command.args.scheduledId);
  return editToken ? ({ ...command, args: { ...command.args, editToken } } as PageCommand) : command;
}

export interface CardHost {
  source: PageSource;
  sessionId: string;
  cwd(): string | undefined;
  /** The draft as client-core last sent it. */
  draft(): DraftState | undefined;
  /** `SessionFeed.editToken`. */
  editToken(itemId: string): string | undefined;
  /** Asks first when background work runs. Resolves with false when the user kept the Pickle. */
  archive(sessionId: string): Promise<CommandOutcome | "kept">;
  /** Says itself why the work did not stop. */
  abort(sessionId: string, scope: "response" | "all"): Promise<void>;
  close(): void;
  open(sessionId: string): void;
  openExternal(url: string): void;
  /** The Pickle's tool calls as the topic has them now. */
  tools(): ToolList;
  /** How many messages a rewind that can still be undone took away (`SessionView.rewindUndo`). */
  rewound(): number | undefined;
  files: CardFiles;
  /** A link or picture that did not open: the reason in words, and the path. */
  onUnopened(path: string, failure: CommandFailure): void;
  /** The Pickle's folder is gone: the message was not sent. */
  onFolderMissing(): void;
  positions: { get(sessionId: string): string | undefined; set(sessionId: string, messageId: string): void };
  openReport(message: PickySessionMessage): void;
  openToolHistory(): void;
  connectAccount(): void;
  /** `/tree` picks a message to go back to. */
  openRewind(): void;
  /** What goes along with the next message, in the order it was added. */
  attachments(): readonly string[];
  /** It left. */
  onSent(): void;
  sends: SendDesk;
  /** What the conversation says of a message sent as this kind now. */
  waits(kind: "steer" | "followUp"): boolean;
  /** Whether the Pickle has a saved Pi session to go back in. */
  canRewind(): boolean;
  /** An action of the card that did not happen: one toast with what it was and why. */
  failed(action: "duplicate" | "rewind" | "undoRewind", failure: CommandFailure): void;
}

/** Typing is stored once it pauses this long (`PickyComposerDraft`: 0.5 s), and when the card goes away. */
const DRAFT_PAUSE_MS = 500;

export interface CardActions extends RoomActions {
  /** Keeps with the draft what goes along with the next message. */
  keepAttachments(attachments: readonly string[]): void;
  /** Stores what was typed last. */
  flushDraft(): void;
  /** The card goes away: a send that comes back from now on is the desk's (`SendDesk.giveBack`). */
  close(): void;
  /**
   * The draft when something else wrote it: a rewind that gave a message back, another window. Undefined while what is typed here is
   * newer, or is what the topic shows.
   */
  draftFromElsewhere(shown: string): string | undefined;
}

export function cardActions(host: CardHost): CardActions {
  const { source, sessionId } = host;
  const answer = (outcome: CommandOutcome): RoomCommandResult => (outcome.ok ? { ok: true, data: outcome.value ?? undefined } : { ok: false, error: roomError(outcome.error) });
  let unsaved: string | undefined;
  let pause: ReturnType<typeof setTimeout> | undefined;
  /** Revision of this page's own last save, which the topic may not show yet. */
  let savedRevision = -1;
  let isClosed = false;
  let reply: DraftState["replyTo"] | undefined;
  let isFirstReply = true;
  let saving: Promise<void> = Promise.resolve();
  const save = async (text: string, more: { attachments?: readonly string[]; replyTo?: DraftState["replyTo"] } = {}): Promise<void> => {
    // The second try takes the revision another window made: the text typed last stays.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const editorRevision = Math.max(savedRevision, host.draft()?.editorRevision ?? 0);
      const outcome = await source.command("draft.set", { draftId: sessionId, editorRevision, text, ...(more.attachments ? { attachments: [...more.attachments] } : {}), ...(more.replyTo === undefined ? {} : { replyTo: more.replyTo }) });
      if (outcome.ok) {
        savedRevision = outcome.value.editorRevision;
        return;
      }
      if (outcome.error.code !== "staleDraft") return;
      savedRevision = -1;
    }
  };
  const flushDraft = (): void => {
    clearTimeout(pause);
    const text = unsaved;
    if (text === undefined) return;
    unsaved = undefined;
    saving = saving.then(() => save(text));
  };
  const send = async (page: Extract<PageCommand, { name: "session.send" | "session.schedule" }>): Promise<RoomCommandResult> => {
    const attachments = [...host.attachments()];
    const { args } = page;
    const isFollowUp = page.name === "session.send" && host.waits(page.args.kind) && showsPendingBubble(args.text, 0, false);
    const running = host.sends.run(() => source.command(page.name, (attachments.length > 0 ? { ...args, attachments } : args) as typeof args) as Promise<CommandOutcome>, isFollowUp ? args.text : undefined);
    if (!running) return BUSY;
    const outcome = await running;
    if (outcome.ok) {
      if (attachments.length > 0) host.onSent();
      return answer(outcome);
    }
    const isFolderMissing = outcome.error.code === "workingDirectoryMissing";
    if (isClosed) await host.sends.giveBack({ text: args.text, attachments, replyTo: args.replyTo ?? null }, { isFolderMissing, text: sendFailureText(roomError(outcome.error), page.name === "session.schedule") });
    else if (isFolderMissing) host.onFolderMissing();
    return answer(outcome);
  };
  const query = async (request: RemoteQuery): ReturnType<RoomActions["query"]> => {
    const asked = roomQuery(source, request, { cwd: host.cwd(), tools: host.tools(), canRewind: host.canRewind() }, ({ error }) => roomError(error));
    return asked ?? UNSUPPORTED;
  };
  return {
    command: async (command) => {
      if (command.type === "session.abort") {
        await host.abort(command.sessionId, command.scope ?? "all");
        // The room would say that a message was not sent.
        return { ok: true };
      }
      if (command.type === "session.archive") {
        if (!command.archived) return answer(await source.command("session.restore", { sessionId: command.sessionId }));
        const outcome = await host.archive(command.sessionId);
        return outcome === "kept" ? { ok: false, error: { code: "rejected", message: "The Pickle was kept." } } : answer(outcome);
      }
      if (command.type === "session.gitRemote") {
        const cwd = host.cwd();
        return cwd ? answer(await source.command("repository.remote", { cwd, action: command.action })) : UNSUPPORTED;
      }
      if (command.type === "session.send" && command.text.trim() === "/tree") {
        host.openRewind();
        return { ok: true };
      }
      const page = withEditToken(pageCommand(command), host.editToken);
      if (!page) return UNSUPPORTED;
      if (page.name === "session.send" || page.name === "session.schedule") return send(page);
      const outcome = await source.command(page.name, page.args);
      const action = ACTIONS[command.type];
      if (!outcome.ok && action) {
        host.failed(action, outcome.error);
        // The room would say it a second time, without the reason.
        return { ok: true };
      }
      // The message that left is in the draft by now, and the topic says whether there is a way back.
      if (outcome.ok && command.type === "session.rewind") {
        const removedMessageCount = host.rewound();
        return { ok: true, data: removedMessageCount === undefined ? {} : { undoAvailable: true, removedMessageCount } };
      }
      return answer(outcome);
    },
    query,
    upload: () => Promise.reject(new Error("Attachments need the desktop shell.")),
    uploadUrl: () => "",
    dictate: () => Promise.reject(new Error("Dictation needs the desktop shell.")),
    fileMeta: async (path) => {
      const file = await host.files.describe(path);
      if (!file) throw new Error("This file is not there.");
      const { kind, name, size, modifiedAt, text, truncated } = file;
      return { kind, name, path: file.path, size, ...(modifiedAt ? { modifiedAt } : {}), ...(text === undefined ? {} : { text }), ...(truncated ? { truncated } : {}) };
    },
    fileUrl: (path) => host.files.imageAddress(path),
    openFile: (path) => void host.files.open(path).then((result) => { if (!result.ok) host.onUnopened(path, result.error); }),
    openExternal: (url) => host.openExternal(url),
    openReport: (message) => host.openReport(message),
    openToolHistory: () => host.openToolHistory(),
    connectAccount: () => host.connectAccount(),
    back: () => host.close(),
    openRoom: (id) => host.open(id),
    loadReadPosition: () => host.positions.get(sessionId),
    saveReadPosition: (messageId) => host.positions.set(sessionId, messageId),
    loadDraft: () => unsaved ?? host.draft()?.text ?? "",
    loadReply: () => host.draft()?.replyTo ?? null,
    saveReply: (replyTo) => {
      if (isClosed) return;
      const isKept = JSON.stringify(replyTo) === JSON.stringify(reply === undefined ? (host.draft()?.replyTo ?? null) : reply);
      // The room first repeats the draft's own; any other reply is the user's, also to the same message again (`setComposerReply`).
      if (replyTo && !(isKept && isFirstReply)) void source.command("ui.select", { sessionId });
      isFirstReply = false;
      if (isKept) return;
      reply = replyTo;
      const text = unsaved;
      saving = saving.then(() => save(text ?? host.draft()?.text ?? "", { replyTo }));
    },
    saveDraft: (text) => {
      if (isClosed) return;
      if (unsaved === undefined && text === host.draft()?.text) return;
      unsaved = text;
      clearTimeout(pause);
      pause = setTimeout(flushDraft, DRAFT_PAUSE_MS);
    },
    keepAttachments: (attachments) => { const text = unsaved; saving = saving.then(() => save(text ?? host.draft()?.text ?? "", { attachments })); },
    flushDraft,
    close: () => { flushDraft(); isClosed = true; },
    draftFromElsewhere: (shown) => {
      const draft = host.draft();
      return unsaved === undefined && draft && draft.editorRevision > savedRevision && draft.text !== shown ? draft.text : undefined;
    },
  };
}
