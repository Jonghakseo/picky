/** PickyTests/PickySessionComposerDraftControllerTests.swift and PickyVisibleQueuePolicyTests.swift, for what the card adds to the room. */
import { describe, expect, it, vi } from "vitest";
import type { PickyQueueItem, PickySessionMessage } from "@src/protocol";
import type { RemoteError } from "@src/remote/protocol";
import type { CommandOutcome, DraftState } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { sessionView } from "../testing/recordings";
import { cardActions, type CardHost } from "./actions";
import { followPlan, planFold } from "./disclosure";
import { cardFiles } from "./files";
import { memoryOf } from "./memory";
import { visibleQueue } from "./queue";
import { scheduledGroups } from "./scheduled";
import { sendDesk, waitsForReply } from "./send-desk";
import { rejoinedDraft, rejoinedFiles, sendFailureText } from "./send-failure";
import { agentSession } from "./view-model";

const AT = "2026-12-01T00:00:00.000Z";
const at = (seconds: number): string => new Date(Date.parse(AT) + seconds * 1_000).toISOString();
const said = (text: string, createdAt = AT, id = "m"): PickySessionMessage => ({ id, kind: "user_text", createdAt, text });
const queued = (text: string, more: Partial<PickyQueueItem> = {}): PickyQueueItem => ({ text, enqueuedAt: AT, ...more });
const REFUSED: CommandOutcome = { ok: false, error: { code: "runtimeUnavailable", message: "no", uncertain: false } };

/** Two cards of one Pickle in a row, on a source that answers a send when the test says so. */
function pickle(draft: DraftState = { text: "", attachments: [], replyTo: null, editorRevision: 1 }) {
  const source = new RecordedSource({ "draft/one": draft });
  const answers: Array<(outcome: CommandOutcome) => void> = [];
  const held = { draft };
  source.answer = (name, args) => {
    if (name === "session.send") return new Promise((resolve) => answers.push(resolve));
    if (name !== "draft.set") return { ok: true, value: null };
    const { text, attachments = held.draft.attachments, replyTo = held.draft.replyTo, editorRevision } = args as DraftState;
    if (editorRevision !== held.draft.editorRevision) return { ok: false, error: { code: "staleDraft", message: "", uncertain: false } };
    held.draft = { text, attachments, replyTo, editorRevision: editorRevision + 1 };
    source.set("draft/one", held.draft);
    return { ok: true, value: { editorRevision: held.draft.editorRevision } };
  };
  const card = (more: Partial<CardHost> = {}) => cardActions({
    source, sessionId: "one", cwd: () => undefined, editToken: () => undefined, draft: () => held.draft, archive: () => Promise.resolve("kept"), close: () => {}, open: () => {}, openExternal: () => {}, tools: () => ({ items: [], older: 0 }), rewound: () => undefined,
    files: cardFiles(source, "one"), onUnopened: () => {}, onFolderMissing: () => {}, abort: () => Promise.resolve(), openReport: () => {}, openToolHistory: () => {}, connectAccount: () => {}, openRewind: () => {}, attachments: () => [], onSent: () => {}, sends: sendDesk(source, "one"),
    waits: () => false, canRewind: () => true, failed: () => {}, positions: { get: () => undefined, set: () => {} }, ...more,
  });
  const send = (actions: ReturnType<typeof card>, text: string, kind: "steer" | "followUp" = "steer") => actions.command({ type: "session.send", sessionId: "one", text, kind });
  return { source, held, answers, card, send, desk: sendDesk(source, "one"), count: () => source.sent.filter(({ name }) => name === "session.send").length };
}

describe("one send at a time", () => {
  // parity: P22-103
  it("also when the card was closed and opened again before the Host answered", async () => {
    const { answers, card, send, desk, count } = pickle();
    const first = card();
    const sending = send(first, "Go");
    first.close();
    expect(desk.isSending.value).toBe(true);
    expect(await send(card(), "Go")).toMatchObject({ ok: false });
    expect(count()).toBe(1);
    answers[0]!({ ok: true, value: null });
    expect(await sending).toMatchObject({ ok: true });
    expect(desk.isSending.value).toBe(false);
    void send(card(), "Next");
    expect(count()).toBe(2);
  });
});

describe("a refused send whose card is gone", () => {
  // parity: P21-136, P22-107
  it("comes back ahead of what was typed since, with its files, its reply and the reason", async () => {
    const replyTo = { role: "assistant", excerpt: "Shall I?" } as const;
    const { held, answers, card, desk } = pickle();
    const actions = card({ attachments: () => ["/shot.png"] });
    const sending = actions.command({ type: "session.send", sessionId: "one", text: "Go", kind: "steer", replyTo });
    actions.saveDraft("and then");
    actions.close();
    // What the room does with its own refusal is too late for a closed card.
    actions.saveDraft("Go\nGo");
    answers[0]!(REFUSED);
    await sending;
    expect(held.draft).toMatchObject({ text: "Go\n\nand then", attachments: ["/shot.png"], replyTo });
    expect(desk.refusal.value).toEqual({ isFolderMissing: false, text: "hud.composer.sendError.unavailable" });
  });

  // parity: P22-107
  it("says why in the next card, and not again in the one after that", async () => {
    const { answers, card, send, desk } = pickle();
    const actions = card();
    const sending = send(actions, "Go");
    actions.close();
    answers[0]!(REFUSED);
    await sending;
    const closed = desk.opened({ giveBack: () => true });
    expect(desk.refusal.value?.text).toBeDefined();
    closed();
    expect(desk.refusal.value).toBeUndefined();
  });

  // parity: P22-107, P22-108, P21-136
  it("goes to the card that is open now, which offers to choose another folder when that was the reason", async () => {
    const { answers, card, send, desk, held } = pickle();
    const actions = card();
    const sending = send(actions, "Go");
    actions.close();
    const giveBack = vi.fn(() => true);
    const closed = desk.opened({ giveBack });
    answers[0]!({ ok: false, error: { code: "workingDirectoryMissing", message: "gone", uncertain: false } });
    await sending;
    expect(giveBack).toHaveBeenCalledWith({ text: "Go", attachments: [], replyTo: null });
    expect(held.draft.text).toBe("");
    expect(desk.refusal.value?.isFolderMissing).toBe(true);
    closed();
    void send(card(), "Again");
    expect(desk.refusal.value).toBeUndefined();
  });
});

describe("a follow-up sent while the Pickle works", () => {
  // parity: P22-105
  it("belongs to the list of what waits, a first message or a steer to the conversation", () => {
    const placed = (["running", "queued", "waiting_for_input", "completed", "blocked", "failed", "cancelled"] as const).filter((status) => waitsForReply("followUp", status, true));
    expect(placed).toEqual(["running", "queued", "waiting_for_input"]);
    expect([waitsForReply("followUp", "waiting_for_input", false), waitsForReply("steer", "running", true)]).toEqual([false, false]);
  });

  // parity: P22-105, P22-104, P21-134
  it("is in that list at once, and only once when the daemon lists it too", async () => {
    const { answers, card, send, desk } = pickle();
    const rows = (queuedFollowUps: PickyQueueItem[] = []) => scheduledGroups({ queuedFollowUps }, [], Date.parse(AT), "en", desk.waiting.value).flatMap((group) => group.rows);
    desk.follow({ messages: [], queued: [] });
    const sending = send(card({ waits: () => true }), "Then deploy", "followUp");
    expect(rows()).toMatchObject([{ text: "Then deploy", isSending: true, isActionable: false }]);
    answers[0]!({ ok: true, value: null });
    await sending;
    expect(rows()).toHaveLength(1);
    const item = queued("Then deploy\r\n", { id: "q" });
    desk.follow({ messages: [], queued: [item] });
    expect(rows([item])).toMatchObject([{ id: "q", isActionable: true }]);
    // It is not back when the user takes it out of the queue.
    desk.follow({ messages: [], queued: [] });
    expect(rows()).toEqual([]);
  });

  // parity: P22-105, P22-106
  it("goes when it was refused, and five seconds after it was taken without ever showing", async () => {
    vi.useFakeTimers();
    try {
      const { answers, card, send, desk } = pickle();
      const actions = card({ waits: () => true });
      const refused = send(actions, "One", "followUp");
      answers[0]!(REFUSED);
      await refused;
      expect(desk.waiting.value).toEqual([]);
      const taken = send(actions, "Two", "followUp");
      answers[1]!({ ok: true, value: null });
      await taken;
      await vi.advanceTimersByTimeAsync(4_900);
      expect(desk.waiting.value).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(desk.waiting.value).toEqual([]);
      // Picky writes the receipt of a command itself.
      void send(actions, "!ls", "followUp");
      expect(desk.waiting.value).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the queue", () => {
  // parity: P22-112, P22-113
  it("leaves out what the conversation has already, but never an item with an id", () => {
    const messages = [said("Look\nhere"), said("late", at(-301))];
    const shown = (items: PickyQueueItem[]) => visibleQueue(items, messages).map(({ text }) => text);
    expect(shown([queued(" Look\r\nhere \n"), queued("late"), queued("other"), queued("  ")])).toEqual(["late", "other"]);
    expect(shown([queued("Look\nhere", { id: "a" }), queued("Look\nhere", { id: "b" })])).toHaveLength(2);
    expect(shown([queued("wrapped prompt", { displayText: "Look\nhere" })])).toEqual([]);
  });

  // parity: P22-112
  it("is filtered on the card, steers and follow-ups alike", () => {
    const list = (items: PickyQueueItem[]) => ({ items, older: 0 });
    const none = list([]);
    const session = agentSession(sessionView("one", { messages: { items: [said("same")], older: 0 }, queue: { steers: list([queued("same")]), followUps: list([queued("same"), queued("new")]), scheduled: none as never, held: none as never } }), 1);
    expect([session.queuedSteers, session.queuedFollowUps?.map(({ text }) => text)]).toEqual([[], ["new"]]);
  });
});

describe("the reason of a refused send", () => {
  // parity: P21-136, P22-107
  it("is the Host's own, or a sentence for what has one", () => {
    const said = (error: Partial<RemoteError>) => sendFailureText({ code: "rejected", message: "The disk is full.", ...error });
    expect(said({ reason: "sessionBusy" })).toBe("hud.composer.sendError.generic");
    expect([said({ reason: "stoppedBeforeDelivery" }), said({ reason: "runtimeRestarting" }), said({ reason: "runtimeUnavailable" }), said({ reason: "workingDirectoryMissing" }), said({ code: "timeout" }), said({ code: "macOffline" })]).toEqual([
      "hud.composer.sendError.stopped", "hud.composer.sendError.restarting", "hud.composer.sendError.unavailable", "hud.workingFolder.missing.title", "hud.composer.sendError.unconfirmed", "remote.room.composer.macOffline",
    ]);
  });

  it("of a timed message is the bare one, or the sentence for a missing plugin; before setup there is none", () => {
    const timed = (error: Partial<RemoteError>) => sendFailureText({ code: "rejected", message: "The time has passed.", ...error }, true);
    expect([timed({}), timed({ reason: "delayedActionUnavailable" }), timed({ code: "timeout" })]).toEqual(["The time has passed.", "remote.room.composer.scheduleUnavailable", "hud.composer.sendError.unconfirmed"]);
    expect(sendFailureText({ code: "rejected", message: "Finish connecting", reason: "setupNeeded" })).toBe("");
  });

  // parity: P22-107
  it("stands beside words that come back with an empty line before newer ones, and files once", () => {
    expect([rejoinedDraft("newer", "sent"), rejoinedDraft(" \n", "sent"), rejoinedDraft("newer", " ")]).toEqual(["sent\n\nnewer", "sent", "newer"]);
    expect(rejoinedFiles(["/new", "/same"], ["/sent", "/same"])).toEqual(["/sent", "/new", "/same"]);
  });
});

// parity: P21-194
it("a plan's list stays as the user left it, folds once at the end, and starts folded with the next plan", () => {
  const [source, plans] = [new RecordedSource({}), new Map<string, boolean>()];
  const plan = planFold(source, "one");
  const at = (isComplete: boolean | undefined): boolean => { followPlan(source, plans, "one", isComplete); return plan.isOpen(); };
  expect(at(false)).toBe(false);
  plan.set(true);
  expect([planFold(source, "one").isOpen(), planFold(source, "another").isOpen(), at(false)]).toEqual([true, false, true]);
  expect(at(true)).toBe(false);
  plan.set(true);
  expect(at(true)).toBe(true);
  expect(at(false)).toBe(false);
  plan.set(true);
  expect(at(undefined)).toBe(false);
});

describe("another display's card of the same Pickle", () => {
  // parity: P21-194, P22-103, P22-170, P22-176
  it("shows what was done here, also when it opens later, and does not fold a plan it sees for the first time", async () => {
    const source = new RecordedSource({ cards: { one: { planOpen: true, sending: true } } });
    const { planOpen, sending, laterAt, askedAgain } = memoryOf(source, "one");
    expect([planOpen.value, sending.value, sendDesk(source, "one").run(async () => ({ ok: true }))]).toEqual([true, true, undefined]);
    followPlan(source, new Map(), "one", true);
    expect(planOpen.value).toBe(true);
    source.set("cards", { one: { planOpen: false, laterAt: AT, askedAgain: ["kim"] } });
    expect([planOpen.value, sending.value, laterAt.value, [...askedAgain.value]]).toEqual([false, false, AT, ["kim"]]);
  });

  // parity: P22-103
  it("holds its own Send from the click on, and is free with the answer, or when the send that broke off is over in client-core too", async () => {
    const source = new RecordedSource({ cards: {} });
    const desk = sendDesk(source, "one");
    let end = (_: { ok: boolean }): void => {};
    const run = desk.run(() => new Promise((resolve) => { end = resolve; }));
    expect(desk.isSending.value).toBe(true);
    source.set("cards", { one: { sending: true } });
    // The link to client-core broke: no answer comes, and nobody can say more until it is back.
    end({ ok: false });
    await run;
    expect(desk.isSending.value).toBe(true);
    source.set("cards", { one: { sending: false } });
    expect(desk.isSending.value).toBe(false);
    expect(source.sent).toEqual([]);
  });

  it("does not take back what this page changed and client-core has not answered", async () => {
    const source = new RecordedSource({ cards: {} });
    let answer = (_: CommandOutcome): void => {};
    source.answer = () => new Promise((resolve) => { answer = resolve; });
    const memory = memoryOf(source, "one");
    memory.keep({ planOpen: true });
    source.set("cards", { one: { planOpen: false } });
    expect(memory.planOpen.value).toBe(true);
    source.set("cards", { one: { planOpen: true } });
    answer({ ok: true, value: null });
    await vi.waitFor(() => expect(source.sent).toEqual([{ name: "ui.keepCard", args: { sessionId: "one", planOpen: true } }]));
    expect(memory.planOpen.value).toBe(true);
  });
});
