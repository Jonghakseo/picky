/** The inbox's rules (`PickyInboxStoreTests`, `PickyHubInboxRowTests`, `...TopicTests`, `...ReminderMenuTests`, `...EmptyStateTests`, `...ContinuationTests`). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InboxItem, InboxItemState, InboxItemSummary, InboxSource } from "@src/domain/inbox";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { answerOf, canShowMonth, isSelectableDay, monthDays, openDraft, reduceDraft, timeSlots, type TimeDraft } from "./custom-time";
import { EMPTY_MAILBOX, isNearLimit, itemsIn, newCount, stepMailbox, visibleItems, type Mailbox, type MailboxCommand, type MailboxEvent } from "./mailbox";
import { adjacentId, emptyKind, latestArrived, metadata, nextArrival, recipientName, recipientOf, relativeTime, reminderAt, rowTime, scheduledTime, sizeText, sourceIcon, sourceText, stateAction, topicItems, topicTime } from "./presentation";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Asia/Seoul";
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterAll(() => { process.env.TZ = zone; });

const local = (month: number, day: number, hour = 0, minute = 0, year = 2026): number => new Date(year, month - 1, day, hour, minute).getTime();
const iso = (at: number): string => new Date(at).toISOString();
const spaces = (text: string): string => text.replaceAll("\u202f", " ");
const item = (id: string, state: InboxItemState, part: Partial<InboxItemSummary> = {}): InboxItemSummary => ({ id, title: `Item ${id}`, source: { kind: "main" }, state, createdAt: iso(0), updatedAt: iso(100), attachmentCount: 0, updates: 0, ...part });
const usage = { items: 1, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 100 };

/** Runs events and keeps the commands. */
function run(...events: MailboxEvent[]): { mailbox: Mailbox; sent: MailboxCommand[]; then(...more: MailboxEvent[]): ReturnType<typeof run> } {
  const after = (start: Mailbox, before: MailboxCommand[], list: MailboxEvent[]): ReturnType<typeof run> => {
    let mailbox = start;
    const sent = [...before];
    for (const event of list) {
      const [next, commands] = stepMailbox(mailbox, event);
      mailbox = next;
      sent.push(...commands);
    }
    return { mailbox, sent, then: (...more) => after(mailbox, sent, more) };
  };
  return after(EMPTY_MAILBOX, [], events);
}
const list = (revision: number, ...items: InboxItemSummary[]): MailboxEvent => ({ type: "snapshot", revision, items, usage });
const sentFor = (sent: MailboxCommand[], type: MailboxCommand["type"]): string[] => sent.filter((command) => command.type === type).map(({ id }) => id);

describe("the mailbox", () => {
  // parity: P12-182, P23-248
  it("sorts items into three tabs and counts the new ones", () => {
    const { mailbox } = run(list(1, item("a", "new"), item("b", "pending"), item("c", "done"), item("d", "scheduled"), item("e", "new")));
    expect([newCount(mailbox), itemsIn(mailbox, "scheduled").length, itemsIn(mailbox, "remaining").map(({ id }) => id), itemsIn(mailbox, "done").length]).toEqual([2, 1, ["a", "b", "e"], 1]);
  });

  it("keeps the newest list, and forgets everything with the connection", () => {
    const { mailbox, then } = run(list(5, item("a", "new")), list(4, item("a", "new"), item("b", "new")));
    expect(mailbox.items.length).toBe(1);
    expect(then({ type: "reset" }, list(1, item("b", "new"))).mailbox.items.map(({ id }) => id)).toEqual(["b"]);
  });

  // parity: P12-186, P11-197
  it("opens a new item once, and again when it arrives again or the mark did not go through", () => {
    const first = run(list(1, item("a", "new"), item("b", "pending")), { type: "select", id: "a" }, { type: "select" }, { type: "select", id: "a" }, { type: "select", id: "b" });
    expect([sentFor(first.sent, "open"), sentFor(first.sent, "read")]).toEqual([["a"], ["a", "b"]]);
    const again = run(list(1, item("a", "new")), { type: "select", id: "a" }, list(2, item("a", "pending")), list(3, item("a", "scheduled")), { type: "select" }, list(4, item("a", "new")), { type: "select", id: "a" });
    expect(sentFor(again.sent, "open")).toEqual(["a", "a"]);
    const refused = run(list(1, item("a", "new")), { type: "select", id: "a" }, { type: "quietlyFailed", command: "open", id: "a" }, { type: "select" }, { type: "select", id: "a" });
    expect([sentFor(refused.sent, "open"), refused.mailbox.changeFailed]).toEqual([["a", "a"], false]);
  });

  // parity: P12-192
  it("reads a body once, and again after an update", () => {
    const body = (updatedAt: string): MailboxEvent => ({ type: "loaded", item: { ...item("a", "pending", { updatedAt }), body: "b", attachments: [] } as InboxItem });
    const read = run(list(1, item("a", "pending")), { type: "select", id: "a" }, body(iso(100)), list(2, item("a", "pending")));
    expect([read.mailbox.loaded.a?.body, sentFor(read.sent, "read")]).toEqual(["b", ["a"]]);
    expect(sentFor(read.then(list(3, item("a", "pending", { updatedAt: iso(200) }))).sent, "read")).toEqual(["a", "a"]);
  });

  // parity: P12-188, P11-200, P22-202
  it("hides a deleted item at once and deletes it only when the time to undo has passed", () => {
    const gone = run(list(1, item("a", "new"), item("b", "new")), { type: "delete", id: "a" });
    expect([visibleItems(gone.mailbox).map(({ id }) => id), newCount(gone.mailbox), sentFor(gone.sent, "remove")]).toEqual([["b"], 1, []]);
    expect(visibleItems(gone.then({ type: "undo" }).mailbox).length).toBe(2);
    expect(sentFor(gone.then({ type: "undo" }, { type: "undoEnded" }).sent, "remove")).toEqual([]);
    const over = gone.then({ type: "undoEnded" });
    expect([over.mailbox.removing, visibleItems(over.mailbox).length, sentFor(over.sent, "remove")]).toEqual([undefined, 1, ["a"]]);
    // A second deletion sends the first; a lost connection brings the waiting one back.
    expect(sentFor(gone.then({ type: "delete", id: "b" }).sent, "remove")).toEqual(["a"]);
    expect(gone.then({ type: "reset" }).mailbox.removing).toBeUndefined();
  });

  // parity: P11-199, P22-201
  it("opens the next item of the tab when the open one leaves it, and leaves it open otherwise", () => {
    const start = run(list(1, item("s", "scheduled"), item("a", "pending"), item("b", "new"), item("c", "pending"), item("d", "done"), item("e", "done")), { type: "select", id: "a" }, { type: "setDone", id: "c", done: true });
    expect(start.mailbox.selectedId).toBe("a");
    const next = start.then({ type: "setDone", id: "a", done: true });
    expect([next.mailbox.selectedId, sentFor(next.sent, "open")]).toEqual(["b", ["b"]]);
    expect(next.then({ type: "select", id: "c" }, { type: "delete", id: "c" }).mailbox.selectedId).toBe("b");
    expect(next.then({ type: "select", id: "e" }, { type: "setDone", id: "e", done: false }).mailbox.selectedId).toBe("d");
    expect(next.then({ type: "select", id: "s" }, { type: "reschedule", id: "s", at: 1 }).mailbox.selectedId).toBe("s");
    const last = next.then({ type: "select", id: "s" }, { type: "receiveNow", id: "s" });
    expect([last.mailbox.selectedId, sentFor(last.sent, "receiveNow")]).toEqual([undefined, ["s"]]);
    // An arrived item that is put off, and a scheduled one that comes now, leave their tab for the next one, or the one above.
    const tabs = run(list(1, item("s", "scheduled"), item("u", "scheduled"), item("a", "pending"), item("b", "pending")));
    const after = (id: string, type: "reschedule" | "receiveNow") => tabs.then({ type: "select", id }, (type === "reschedule" ? { type, id, at: 1 } : { type, id })).mailbox.selectedId;
    expect([after("a", "reschedule"), after("b", "reschedule"), after("s", "receiveNow"), after("u", "receiveNow")]).toEqual(["b", "a", "u", "s"]);
  });

  // parity: P11-196, P23-253
  it("warns from four fifths on, and says that a change failed until the next list", () => {
    expect([{ ...usage, items: 1599 }, { ...usage, items: 1600 }, { ...usage, attachmentBytes: 80 }].map(isNearLimit)).toEqual([false, true, true]);
    const failed = run(list(1), { type: "changeFailed" });
    expect([failed.mailbox.changeFailed, failed.then(list(2)).mailbox.changeFailed]).toEqual([true, false]);
  });
});

describe("what a row says", () => {
  // parity: P12-190, P11-204, P23-250
  it("names the source of every kind", () => {
    const text = (source: InboxSource, meeting?: Parameters<typeof sourceText>[2]) => spaces(sourceText(item("i", "new", { source }), "Lumi", meeting));
    expect([text({ kind: "main" }), text({ kind: "main", label: "Old name" }), text({ kind: "task", label: "Report" }), text({ kind: "pickle", label: " Release notes " }), text({ kind: "cron" }), text({ kind: "cli", label: "deploy-bot" }), text({ kind: "remote", label: "Galaxy" }), text({ kind: "meeting" })])
      .toEqual(["Lumi", "Old name", "Lumi task \u00b7 Report", "Pickle \u00b7 Release notes", "Scheduled job", "Command line \u00b7 deploy-bot", "Remote access \u00b7 Galaxy", "Meeting"]);
    expect(new Set(["main", "task", "pickle", "cron", "cli", "remote", "meeting"].map(sourceIcon)).size).toBe(7);
    // Of a newer Host: a post with its label, or the agent's name.
    const unknown = { kind: "satellite" } as unknown as InboxSource;
    expect([text(unknown), text({ ...unknown, label: "Orbit" }), sourceIcon("satellite")]).toEqual(["Lumi", "Orbit", "tray"]);
    const meeting = { title: "m", status: "planned", briefingItemId: "i", event: { title: "m", start: local(11, 2, 13) } };
    expect([text({ kind: "meeting" }, meeting), text({ kind: "meeting" }, { ...meeting, briefingItemId: "newer" })]).toEqual(["Meeting briefing \u00b7 starts 1:00 PM", "Meeting"]);
  });

  // parity: P12-191
  it("names today and yesterday, then the weekday, then the date", () => {
    const now = local(11, 11, 16);
    const text = (at: number): string => spaces(relativeTime(at, now));
    expect([text(local(11, 11, 15, 30)), text(local(11, 10, 9)), text(local(11, 5, 9)), text(local(11, 4, 9)), text(local(12, 30, 9, 0, 2025))]).toEqual(["Today 3:30 PM", "Yesterday 9:00 AM", "Thursday 9:00 AM", "Nov 4", "Dec 30, 2025"]);
    setLocale("ko");
    expect([text(local(11, 11, 15, 30)), scheduledTime(local(11, 17, 15, 30))]).toEqual(["\uc624\ub298 \uc624\ud6c4 3:30", "11\uc6d4 17\uc77c (\ud654) \uc624\ud6c4 3:30"]);
    setLocale("en");
    expect(rowTime(item("a", "scheduled", { deliverAt: iso(local(11, 17, 15, 30)) }), now)).toBe(scheduledTime(local(11, 17, 15, 30)));
  });

  // parity: P12-194, P23-252
  it("adds the schedule, a late arrival and the updates", () => {
    const now = local(11, 11, 16);
    const parts = (part: Partial<InboxItemSummary>, state: InboxItemState = "pending") => metadata(item("a", state, { createdAt: iso(local(11, 10, 9)), ...part }), now).map(spaces);
    expect(parts({ deliverAt: iso(local(11, 11, 9)), deliveredAt: iso(local(11, 11, 9, 2)) })).toEqual(["Today 9:02 AM", "Scheduled Yesterday 9:00 AM"]);
    expect(parts({ deliverAt: iso(local(11, 11, 9)), deliveredAt: iso(local(11, 11, 9, 3)), updates: 2 }).slice(2)).toEqual([expect.stringMatching(/^Was due .*9:00 AM$/), expect.stringMatching(/2/)]);
    expect(parts({}, "scheduled")).toEqual(["Scheduled Yesterday 9:00 AM"]);
  });

  // parity: P12-184, P12-186
  it("handles or puts back, and moves one row at a time", () => {
    expect((["scheduled", "new", "pending", "done"] as const).map((state) => stateAction(state).done)).toEqual([true, true, true, false]);
    const ids = ["a", "b", "c"];
    expect([adjacentId(ids, "b", true), adjacentId(ids, "b", false), adjacentId(ids, "c", true), adjacentId(ids, "a", false), adjacentId(ids, undefined, true), adjacentId(ids, "gone", false), adjacentId([], undefined, true)]).toEqual(["c", "a", undefined, undefined, "a", "c", undefined]);
  });

  // parity: P12-202
  it("counts sizes in decimal units", () => {
    expect([0, 999, 12_345, 999_600, 1_250_000, 3_456_000_000].map(sizeText)).toEqual(["0 bytes", "999 bytes", "12 KB", "1 MB", "1.3 MB", "3.46 GB"]);
  });

  // parity: P12-195, P11-205, P23-252
  it("lists a topic from every tab, the newest first, and leads to the newest that arrived", () => {
    const at = (seconds: number, topic: string | undefined, state: InboxItemState) => ({ createdAt: iso(seconds), ...(state === "scheduled" ? { deliverAt: iso(seconds) } : { deliveredAt: iso(seconds) }), ...(topic ? { topic } : {}) });
    const items = [item("week-1", "done", at(1_000, "weekly", "done")), item("next", "scheduled", at(9_000, "weekly", "scheduled")), item("other", "new", at(5_000, "release", "new")), item("week-3", "new", at(3_000, "weekly", "new")), item("week-2", "pending", at(2_000, "weekly", "pending")), item("no-key", "new", at(4_000, undefined, "new"))];
    const topic = topicItems(items[3]!, items);
    expect([topic.map(({ id }) => id), topicItems(items[5]!, items).length, latestArrived(topic, "week-1")?.id, latestArrived(topic, "week-3")]).toEqual([["next", "week-3", "week-2", "week-1"], 1, "week-3", undefined]);
    expect(spaces(topicTime(item("a", "new", { deliveredAt: iso(local(11, 2, 9)) }), local(11, 2, 12)))).toBe("9:00 AM");
  });

  // parity: P12-209, P12-210, P11-195
  it("chooses what an empty tab says", () => {
    const soonest = item("soonest", "scheduled", { deliverAt: iso(2_000) });
    const items = [item("later", "scheduled", { deliverAt: iso(3_000) }), item("handled", "done"), soonest, item("undated", "scheduled")];
    expect([nextArrival(items), emptyKind("remaining", items)]).toEqual([soonest, { kind: "remainingWithNext", next: soonest }]);
    expect((["remaining", "scheduled", "done"] as const).map((tab) => emptyKind(tab, [item("handled", "done")]).kind)).toEqual(["remaining", "scheduled", "done"]);
    expect(emptyKind("remaining", []).kind).toBe("inbox");
  });
});

describe("writing back", () => {
  // parity: P12-203, P11-201
  it("goes to the Pickle while it is in the dock, otherwise to the main agent", () => {
    const source: InboxSource = { kind: "pickle", label: "Release notes", sessionId: "s1" };
    const live = recipientOf(source, (id) => id === "s1");
    expect([live, recipientName(live, source, "Lumi")]).toEqual([{ kind: "pickle", sessionId: "s1" }, "Release notes"]);
    const gone = recipientOf(source, () => false);
    expect([gone.kind, recipientName(gone, source, "Lumi")]).toEqual(["main", "Lumi"]);
    expect((["main", "task", "cron", "cli"] as const).map((kind) => recipientOf({ kind, sessionId: "s1" }, () => true).kind)).toEqual(["main", "main", "main", "main"]);
  });
});

describe("reminding again", () => {
  /** A Monday evening. */
  const now = local(11, 2, 21, 20);

  // parity: P12-198, P12-185
  it("offers the same time in one, three and seven days, in whole minutes", () => {
    expect([1, 3, 7].map((days) => reminderAt(days, now + 42_000))).toEqual([local(11, 3, 21, 20), local(11, 5, 21, 20), local(11, 9, 21, 20)]);
  });

  // parity: P12-199
  it("opens a custom time on an arrival ahead, otherwise on the next full hour", () => {
    const opened = (arrival?: number) => answerOf(openDraft(arrival, now), now);
    expect([opened(local(11, 4, 15, 30)), opened(now - 3_600_000), opened()]).toEqual([{ kind: "valid", at: local(11, 4, 15, 30) }, { kind: "valid", at: local(11, 2, 22) }, { kind: "valid", at: local(11, 2, 22) }]);
  });

  // parity: P12-198
  it("ends the calendar after 90 days", () => {
    const [last, after] = [local(1, 31, 0, 0, 2027), local(2, 1, 0, 0, 2027)];
    expect([isSelectableDay(last, now), isSelectableDay(after, now), isSelectableDay(local(11, 1), now)]).toEqual([true, false, false]);
    const january: TimeDraft = { ...openDraft(undefined, now), month: local(1, 1, 0, 0, 2027) };
    expect([canShowMonth(january, 1, now), canShowMonth(january, -1, now), canShowMonth(openDraft(undefined, now), -1, now)]).toEqual([false, true, false]);
    const days = monthDays(january, now);
    expect([days.length, days.filter(({ isInMonth }) => isInMonth).length, new Date(days[0]!.day).getDay()]).toEqual([42, 31, 0]);
  });

  it("reads a time as people write it, and an open half of the day as the next one", () => {
    const read = (text: string, day = local(11, 3)): string => {
      const answer = answerOf({ ...openDraft(undefined, now), day, text }, now);
      return answer.kind === "valid" ? `${new Date(answer.at).getHours()}:${new Date(answer.at).getMinutes()}` : answer.kind;
    };
    expect(["15:30", "3:07", "1530", "15", "\uc624\ud6c4 3\uc2dc", "3\uc2dc \ubc18", "3:30pm", "12am", "3:00 PM"].map((text) => read(text))).toEqual(["15:30", "3:7", "15:30", "15:0", "15:0", "3:30", "15:30", "0:0", "15:0"]);
    expect([read("10:00", local(11, 2)), read("9:00", local(11, 2)), read("20:00", local(11, 2)), read("25"), read("3:7"), read("13pm"), read("soon")]).toEqual(["22:0", "past", "past", "invalid", "invalid", "invalid", "invalid"]);
  });

  it("writes a finished time the usual way, or marks it", () => {
    const draft = { ...openDraft(undefined, now), day: local(11, 3), text: "1507" };
    expect(spaces(reduceDraft(draft, { type: "committed", now }).text)).toBe("3:07 PM");
    const wrong = reduceDraft({ ...draft, text: "soon" }, { type: "committed", now });
    expect([wrong.showsError, reduceDraft(wrong, { type: "typed", text: "soo" }).showsError]).toEqual([true, false]);
    expect(timeSlots(local(11, 2), now)[0]).toBe(local(11, 2, 21, 30));
  });
});
