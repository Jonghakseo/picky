import { describe, expect, it, vi } from "vitest";
import type { RemoteCommand } from "@src/remote/protocol";
import type { CommandName, CommandOutcome, DraftState, PresenceLine } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { conversation, dockRow, sessionView } from "../testing/recordings";
import { cardActions, pageCommand, roomError, type CardHost } from "./actions";
import { messageMenu } from "./BubbleMenu";
import { cardFiles } from "./files";
import { sendDesk } from "./send-desk";
import { roomViewModel, type CardInput } from "./view-model";

const CONNECTED = { status: "connected", sessions: "complete", everLoaded: true, host: null } as const;

describe("the room's view of a Pickle", () => {
  const input = (more: Partial<CardInput> = {}): CardInput => ({ sessionId: "one", state: undefined, row: dockRow("one", "running"), connection: CONNECTED, linked: true, locale: "ko", untitled: "새 피클", revision: 1, ...more });

  it("has the dock's title and status before the conversation arrives, and is not an empty conversation", () => {
    const vm = roomViewModel(input({ state: { availability: "loading" } }));
    expect(vm).toMatchObject({ loading: true, room: { title: "피클 one", status: "running" }, layout: "wide" });
    expect(vm.session).toBeUndefined();
  });

  it("carries what the topic holds, and leaves out a list the Host left out", () => {
    const view = sessionView("one", { messages: conversation(2), todo: { items: [], updatedAt: "2026-01-01T00:00:00Z" } as never, unread: true });
    const { session, room } = roomViewModel(input({ state: { availability: "ready", session: view } }));
    expect(session?.messages?.map(({ id }) => id)).toEqual(["u0", "a0", "u1", "a1"]);
    expect(session).toMatchObject({ title: "결제 모듈 리팩터", cwd: "/Users/me/shop", unread: true, currentAssistantRun: { model: "mock/gpt-5.5" } });
    expect(session).not.toHaveProperty("asyncTasks");
    expect(room.unread).toBe(true);
  });

  it("words a placeholder title in the page's language, but not a name the user gave", () => {
    const titled = (titleOrigin?: "user") => roomViewModel(input({ row: { ...dockRow("one", "completed", { title: "New Pickle · shop" }), titleOrigin } })).room.title;
    expect([titled(), titled("user")]).toEqual(["새 피클 · shop", "New Pickle · shop"]);
  });

  it("says when the Host or the page is away", () => {
    const vm = roomViewModel(input({ connection: { ...CONNECTED, status: "hostMissing" }, linked: false }));
    expect([vm.macConnected, vm.online]).toEqual([false, false]);
  });

  // parity: P01-117, P01-122, P01-123, P03-095, P21-106
  it("has the working line client-core holds, whatever the tools and the clock say meanwhile", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const drawn = (line: PresenceLine | null) => {
      const running = { toolCallId: "t", name: "write", status: "running", preview: "", argsPreview: '{"path":"/other.ts"}' } as const;
      const view = sessionView("one", { meta: { ...sessionView("one").meta, status: line?.phase === "waitingForInput" ? "waiting_for_input" : "running" }, messages: { items: [{ id: "u", kind: "user_text", text: "x", createdAt: at }], older: 0 }, tools: { items: [running], older: 0 }, presence: { writing: false, preparingTool: false, retry: null, line } });
      return roomViewModel(input({ state: { availability: "ready", session: view } })).presence!(Date.parse(at) + 60_000);
    };
    for (const phase of ["thinking", "writing", "preparing"] as const) expect(drawn({ phase, startedAt: at })).toMatchObject({ phase, startedAt: at });
    expect(drawn({ phase: "readingFile", detail: "a.ts", path: "C:\\shop\\a.ts", startedAt: at })).toMatchObject({ phase: "readingFile", detail: "a.ts", detailHelp: "C:\\shop\\a.ts", startedAt: at });
    expect(drawn({ phase: "editingFile" })).toEqual({ phase: "editingFile", row: { "aria-label": "hud.presence.editingFile", title: "hud.toolCall.row.hint" } });
    expect([drawn({ phase: "working", detail: "Run tests" }), drawn({ phase: "workFailed", detail: "Run tests" }), drawn({ phase: "workCompleted" })].map((line) => [line!.phase, line!.detail])).toEqual([["working", "Run tests"], ["workFailed", "Run tests"], ["workCompleted", undefined]]);
    expect(drawn({ phase: "retrying", attempt: 2, maxAttempts: 5, detail: "429 · Slow down", retryAt: "2026-01-01T00:01:08Z" })).toMatchObject({ phase: "retrying", titleArgs: [2, 5], retryInSeconds: 8, detail: "429 · Slow down" });
    expect(drawn(null)).toBeNull();
    expect([drawn({ phase: "waitingForNetwork" })!.phase, drawn({ phase: "waitingForInput" })!.phase]).toEqual(["waitingForNetwork", "waitingForInput"]);
  });
});

describe("the room's commands", () => {
  it("become client-core's, with its names", () => {
    const commands: Array<[RemoteCommand, unknown]> = [
      [{ type: "session.send", sessionId: "s", text: "hi", kind: "steer", uploadIds: undefined, replyTo: undefined }, { name: "session.send", args: { sessionId: "s", text: "hi", kind: "steer" } }],
      [{ type: "session.setNotify", sessionId: "s", target: "macos", enabled: true }, { name: "session.setNotify", args: { sessionId: "s", channel: "system", enabled: true } }],
      [{ type: "session.setThinking", sessionId: "s", thinkingLevel: "high" }, { name: "session.setThinking", args: { sessionId: "s", level: "high" } }],
      [{ type: "session.duplicate", sessionId: "s" }, { name: "pickle.duplicate", args: { sessionId: "s" } }],
    ];
    for (const [command, page] of commands) expect(pageCommand(command)).toEqual(page);
    expect(pageCommand({ type: "main.new" })).toBeUndefined();
  });

  it("fail in the room's words: an unanswered one is not said to have failed, a refusal keeps the Host's code", () => {
    expect(roomError({ code: "noAnswer", message: "m", uncertain: true }).code).toBe("timeout");
    expect(roomError({ code: "notConnected", message: "m", uncertain: false }).code).toBe("macOffline");
    expect(roomError({ code: "runtimeRestarting", message: "m", uncertain: false })).toEqual({ code: "rejected", message: "m", reason: "runtimeRestarting" });
  });
});

// parity: P21-212
it("a message without words has no menu, so there is nothing to copy", () => {
  const menu = (text: string) => messageMenu({ id: "m", kind: "agent_text", createdAt: "2026-12-20T01:00:00Z", text }, "", {} as never);
  expect([menu(" \n "), menu("Hi").length > 0]).toEqual([[], true]);
});

describe("a draft", () => {
  function host(draft: DraftState, answer: (name: CommandName, args: { editorRevision: number; text: string }) => CommandOutcome) {
    const source = new RecordedSource({});
    source.answer = (name, args) => answer(name, args as never);
    const card: CardHost = { source, sessionId: "one", cwd: () => undefined, editToken: () => undefined, draft: () => draft, archive: () => Promise.resolve("kept"), close: () => {}, open: () => {}, openExternal: () => {}, tools: () => ({ items: [], older: 0 }), rewound: () => 2, files: cardFiles(source, "one"), onUnopened: () => {}, onFolderMissing: vi.fn(), abort: () => Promise.resolve(), openReport: () => {}, openToolHistory: () => {}, connectAccount: () => {}, openRewind: vi.fn(), attachments: () => [], onSent: vi.fn(), sends: sendDesk(source, "one"), waits: () => false, canRewind: () => true, failed: vi.fn(), positions: { get: () => undefined, set: () => {} } };
    return { source, card, actions: cardActions(card) };
  }

  // parity: P02-148, P22-097
  it("is stored once typing pauses, and at once when the card goes away", async () => {
    vi.useFakeTimers();
    try {
      const { source, actions } = host({ text: "", attachments: [], replyTo: null, editorRevision: 3 }, () => ({ ok: true, value: { editorRevision: 4 } }));
      actions.saveDraft("a");
      await vi.advanceTimersByTimeAsync(400);
      actions.saveDraft("ab");
      await vi.advanceTimersByTimeAsync(499);
      expect(source.sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(source.sent).toEqual([{ name: "draft.set", args: { draftId: "one", editorRevision: 3, text: "ab" } }]);
      actions.saveDraft("abc");
      expect(actions.loadDraft()).toBe("abc");
      actions.flushDraft();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.sent.at(-1)?.args).toEqual({ draftId: "one", editorRevision: 4, text: "abc" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("changed in another window meanwhile is saved on that window's revision", async () => {
    const draft = { text: "", attachments: [], replyTo: null, editorRevision: 1 };
    const { source, actions } = host(draft, (_name, args) => {
      if (args.editorRevision !== 7) {
        draft.editorRevision = 7;
        return { ok: false, error: { code: "staleDraft", message: "", uncertain: false } };
      }
      return { ok: true, value: { editorRevision: 8 } };
    });
    actions.saveDraft("mine");
    actions.flushDraft();
    await vi.waitFor(() => expect(source.sent).toHaveLength(2));
    expect(source.sent[1]?.args).toMatchObject({ editorRevision: 7, text: "mine" });
  });

  // parity: P02-150
  it("written elsewhere comes into the composer, unless what is typed here is newer", async () => {
    const draft = { text: "", attachments: [], replyTo: null, editorRevision: 1 };
    const { actions } = host(draft, () => ({ ok: true, value: { editorRevision: 3 } }));
    expect(actions.draftFromElsewhere("")).toBeUndefined();
    Object.assign(draft, { text: "given back", editorRevision: 2 });
    expect(actions.draftFromElsewhere("")).toBe("given back");
    actions.saveDraft("mine");
    expect(actions.draftFromElsewhere("mine")).toBeUndefined();
    actions.flushDraft();
    await vi.waitFor(() => expect(actions.draftFromElsewhere("mine")).toBeUndefined());
    // Its own save is no news either.
    Object.assign(draft, { text: "mine", editorRevision: 3 });
    expect(actions.draftFromElsewhere("typed on")).toBeUndefined();
  });

  // parity: P02-191
  it("takes the links that go along as attachments, forgets them once they left, and `/tree` sends nothing", async () => {
    const { source, card, actions } = host({ text: "", attachments: [], replyTo: null, editorRevision: 1 }, () => ({ ok: true, value: null }));
    const send = (text: string) => actions.command({ type: "session.send", sessionId: "one", text, kind: "steer" });
    const lastSent = () => source.sent.filter(({ name }) => name === "session.send").at(-1)!.args;
    await send("a");
    expect([lastSent(), vi.mocked(card.onSent).mock.calls.length]).toEqual([{ sessionId: "one", text: "a", kind: "steer" }, 0]);
    card.attachments = () => ["picky://hub/usage"];
    await send("");
    expect(lastSent()).toMatchObject({ attachments: ["picky://hub/usage"] });
    expect(card.onSent).toHaveBeenCalledOnce();
    const before = source.sent.length;
    expect(await send(" /tree ")).toEqual({ ok: true });
    expect([source.sent.length - before, vi.mocked(card.openRewind).mock.calls.length]).toEqual([0, 1]);
  });

  // parity: P03-177, P03-174
  it("is not all a command changes: a rewind says what can be undone, and a send without its folder says so", async () => {
    const draft = { text: "", attachments: [], replyTo: null, editorRevision: 1 };
    const { actions, card } = host(draft, (name) => (name === "session.rewind" ? { ok: true, value: null } : { ok: false, error: { code: "workingDirectoryMissing", message: "gone", uncertain: false } }));
    expect(await actions.command({ type: "session.rewind", sessionId: "one", entryId: "e" })).toEqual({ ok: true, data: { undoAvailable: true, removedMessageCount: 2 } });
    expect(card.onFolderMissing).not.toHaveBeenCalled();
    expect(await actions.command({ type: "session.send", sessionId: "one", text: "a", kind: "steer" })).toMatchObject({ ok: false, error: { reason: "workingDirectoryMissing" } });
    expect(card.onFolderMissing).toHaveBeenCalledOnce();
  });

  // parity: P22-127
  it("that does not duplicate, rewind or undo says so once, outside the room", async () => {
    const error = { code: "failed", message: "no", uncertain: false };
    const { actions, card } = host({ text: "", attachments: [], replyTo: null, editorRevision: 1 }, () => ({ ok: false, error }));
    for (const command of [{ type: "session.duplicate", sessionId: "one" }, { type: "session.rewind", sessionId: "one", entryId: "e" }, { type: "session.rewindUndo", sessionId: "one" }] as const) {
      // A refusal here would make the room say it a second time.
      expect(await actions.command(command)).toEqual({ ok: true });
    }
    expect(vi.mocked(card.failed).mock.calls).toEqual([["duplicate", error], ["rewind", error], ["undoRewind", error]]);
  });

  // parity: P21-141, P22-109
  it("keeps the message it replies to, until the reply left", async () => {
    const draft: DraftState = { text: "", attachments: [], replyTo: null, editorRevision: 1 };
    const { source, actions } = host(draft, () => ({ ok: true, value: { editorRevision: 2 } }));
    const quoted = { role: "assistant", excerpt: "Shall I?" } as const;
    actions.saveReply!(null);
    actions.saveReply!(quoted);
    const saved = () => source.sent.filter(({ name }) => name === "draft.set").map(({ args }) => args);
    const selected = () => source.sent.filter(({ name }) => name === "ui.select").length;
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]).toMatchObject({ draftId: "one", replyTo: quoted });
    // To the same message again: nothing to save, and still the user is with this Pickle.
    actions.saveReply!({ ...quoted });
    expect([selected(), saved().length]).toEqual([2, 1]);
    Object.assign(draft, { replyTo: quoted });
    expect(actions.loadReply!()).toEqual(quoted);
    actions.saveReply!(null);
    await vi.waitFor(() => expect(saved()).toHaveLength(2));
    expect([saved()[1], selected()]).toEqual([expect.objectContaining({ replyTo: null }), 2]);
    // A card that opens on a draft with a reply repeats it, which is no choice of the user's.
    const next = host({ ...draft, replyTo: quoted }, () => ({ ok: true, value: { editorRevision: 2 } }));
    next.actions.saveReply!(quoted);
    expect(next.source.sent).toEqual([]);
  });
});
