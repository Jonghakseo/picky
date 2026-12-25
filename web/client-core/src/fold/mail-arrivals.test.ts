/** `PickyInboxArrivalNoticePresenterTests`: how long the dock's row for new mail stays, and what it counts. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxItemSummary } from "../page/protocol";
import { MailArrivals } from "./mail-arrivals";

const item = (id: string): InboxItemSummary => ({ id, title: id }) as InboxItemSummary;
let changes: number;
let mail: MailArrivals;
const ids = (): string[] => mail.list.map(({ id }) => id);

beforeEach(() => {
  vi.useFakeTimers();
  changes = 0;
  mail = new MailArrivals(() => { changes += 1; });
});
afterEach(() => {
  mail.stop();
  vi.useRealTimers();
});

// parity: P22-206
it("shows the newest for eight seconds from its own arrival, with the ones before it", () => {
  mail.add(item("a"));
  vi.advanceTimersByTime(7_000);
  mail.add(item("b"));
  vi.advanceTimersByTime(7_999);
  expect([ids(), mail.others]).toEqual([["a", "b"], 1]);
  vi.advanceTimersByTime(1);
  expect([ids(), changes]).toEqual([[], 3]);
  // The next one counts from nothing.
  mail.add(item("c"));
  expect([ids(), mail.others]).toEqual([["c"], 0]);
});

// parity: P22-206
it("counts every arrival, also of an item that came before and of more than it keeps", () => {
  mail.add(item("a"));
  mail.add(item("a"));
  expect([ids(), mail.others]).toEqual([["a"], 1]);
  for (let index = 0; index < 23; index += 1) mail.add(item(`n${index}`));
  expect([ids().at(-1), mail.others]).toEqual(["n22", 24]);
  mail.clear();
  expect(mail.others).toBe(0);
});

// parity: P22-207
it("stays while the pointer is over it on some display, and then for the full time again", () => {
  mail.add(item("a"));
  mail.hover("left", true);
  mail.hover("right", true);
  vi.advanceTimersByTime(60_000);
  // Another arrival under the pointer does not start the time either.
  mail.add(item("b"));
  mail.hover("left", false);
  vi.advanceTimersByTime(60_000);
  expect(ids()).toEqual(["a", "b"]);
  mail.hover("right", false);
  vi.advanceTimersByTime(7_999);
  expect(ids()).toEqual(["a", "b"]);
  vi.advanceTimersByTime(1);
  expect(ids()).toEqual([]);
});

it("goes as a whole when it is opened or closed, and forgets the pointer", () => {
  mail.add(item("a"));
  mail.add(item("b"));
  mail.hover("left", true);
  mail.clear();
  expect(ids()).toEqual([]);
  mail.add(item("c"));
  vi.advanceTimersByTime(8_000);
  expect(ids()).toEqual([]);
});
