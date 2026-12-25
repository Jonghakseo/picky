import { describe, expect, it } from "vitest";
import type { InboxItemSummary } from "@src/domain/inbox";
import type { CommandName, CommandOutcome, FirstOf, MailboxState } from "../../../../client-core/src/page/protocol";
import { RecordedSource } from "../../page/source";
import type { HubHost } from "../host";
import { followWhole, meetingFailure } from "./home";
import { mailbox } from "./mailbox";

const AT = "2026-12-23T09:00:00.000Z";
const item = (id: string, part: Partial<InboxItemSummary> = {}): InboxItemSummary => ({ id, title: id, source: { kind: "main" }, state: "new", createdAt: AT, updatedAt: AT, attachmentCount: 0, updates: 0, ...part });
const usage = { items: 1, maxItems: 10, attachmentBytes: 0, maxAttachmentBytes: 10 };
const firstOf = (items: InboxItemSummary[], more = 0, moreVersion = 0): FirstOf<InboxItemSummary> => ({ items, more, moreVersion });
const state = (revision: number, items: FirstOf<InboxItemSummary>): MailboxState => ({ loaded: true, revision, items, usage });
const LOST: MailboxState = { loaded: false, revision: -1, items: firstOf([]), usage: null };
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A source that answers with `answers`, and everything else with an empty success. */
function sourceWith(topics: ConstructorParameters<typeof RecordedSource>[0], answers: Partial<Record<CommandName, (args: never) => CommandOutcome>> = {}): RecordedSource {
  const source = new RecordedSource(topics);
  source.answer = (name, args) => answers[name]?.(args as never) ?? ({ ok: true, value: null } as CommandOutcome);
  return source;
}
const hostOf = (source: RecordedSource) => ({ source }) as unknown as HubHost;

describe("a list longer than its topic", () => {
  it("is read to its end, once, and again only when the rest changed", async () => {
    let all = ["a", "b", "c", "d", "e"].map((id) => item(id));
    const list = ({ from }: { from: number }): CommandOutcome => ({ ok: true, value: firstOf(all.slice(from, from + 2), Math.max(all.length - from - 2, 0), 1) }) as CommandOutcome;
    const source = sourceWith({ mailbox: state(1, firstOf(all.slice(0, 1), 4, 1)) }, { "mailbox.list": list });
    let shown: string[] = [];
    const stop = followWhole(source, "mailbox", (_state, items) => { shown = items.map(({ id }) => id); });
    expect(shown).toEqual(["a"]);
    await turn();
    expect(shown).toEqual(["a", "b", "c", "d", "e"]);
    expect(source.sent.map(({ args }) => args)).toEqual([{ from: 1 }, { from: 3 }]);
    source.set("mailbox", state(2, firstOf([item("a", { title: "new" })], 4, 1)));
    await turn();
    expect(source.sent).toHaveLength(2);
    expect(shown).toHaveLength(5);
    all = all.slice(0, 3);
    source.set("mailbox", state(3, firstOf(all.slice(0, 1), 2, 2)));
    await turn();
    expect(shown).toEqual(["a", "b", "c"]);
    stop();
  });
});

describe("the inbox on client-core", () => {
  // parity: P22-198, P22-199, P11-199
  it("marks a new item opened, loads its body, and sends each change", async () => {
    const source = sourceWith({ mailbox: state(1, firstOf([item("a"), item("b")])) }, { "mailbox.item": () => ({ ok: true, value: { ...item("a"), body: "words", attachments: [] } }) as CommandOutcome });
    const { state: held, step } = mailbox(hostOf(source));
    step({ type: "select", id: "a" });
    await turn();
    expect(source.sent).toEqual([{ name: "inbox.markOpened", args: { itemId: "a" } }, { name: "mailbox.item", args: { itemId: "a" } }]);
    expect(held.value.loaded.a?.body).toBe("words");
    source.sent.length = 0;
    step({ type: "reschedule", id: "b", at: Date.parse(AT) });
    step({ type: "receiveNow", id: "b" });
    step({ type: "setDone", id: "b", done: true });
    step({ type: "delete", id: "b" });
    step({ type: "undoEnded" });
    expect(source.sent).toEqual([
      { name: "mailbox.reschedule", args: { itemId: "b", deliverAt: AT } }, { name: "mailbox.reschedule", args: { itemId: "b", now: true } },
      { name: "mailbox.setDone", args: { itemId: "b", done: true } }, { name: "mailbox.remove", args: { itemId: "b" } },
    ]);
  });

  // parity: P22-203, P22-204
  it("says a refused change until the next list, and starts over with another connection", async () => {
    const source = sourceWith({ mailbox: state(7, firstOf([item("a")])) }, { "mailbox.setDone": () => ({ ok: false, error: { code: "inboxWriteFailed", message: "no", uncertain: false } }) });
    const { state: held, step } = mailbox(hostOf(source));
    step({ type: "setDone", id: "a", done: true });
    await turn();
    expect(held.value.changeFailed).toBe(true);
    source.set("mailbox", state(8, firstOf([item("a")])));
    expect(held.value.changeFailed).toBe(false);
    step({ type: "delete", id: "a" });
    source.set("mailbox", LOST);
    expect(held.value).toMatchObject({ hasSnapshot: false, items: [] });
    expect(held.value.removing).toBeUndefined();
    // The next Host counts its lists from the start.
    source.set("mailbox", state(1, firstOf([item("a")])));
    expect(held.value).toMatchObject({ hasSnapshot: true, revision: 1, items: [{ id: "a" }] });
  });
});

// parity: P23-281, P11-009
it("tells a page why there was no answer", () => {
  const failure = { message: "", uncertain: true };
  expect(meetingFailure({ ...failure, code: "noAnswer", noAnswer: "timeout" })).toEqual({ code: "timedOut" });
  expect(meetingFailure({ ...failure, code: "noAnswer", noAnswer: "disconnected" })).toEqual({ code: "disconnected" });
  expect(meetingFailure({ ...failure, code: "notConnected" })).toEqual({ code: "disconnected" });
  expect(meetingFailure({ ...failure, code: "meetingWrongState" })).toEqual({ code: "meetingWrongState" });
});
