import { afterEach, expect, it, vi } from "vitest";
import { connectInProcess } from "./bridge/in-process";
import { CardMemories } from "./card-memory";
import { fakeHost, listed, run, settled, startCore, state } from "./testing/core-page";
import { until } from "./testing/fake-host";

afterEach(() => { vi.useRealTimers(); });
const step = (status: string) => ({ id: status, content: status, status });

// parity: P21-194, P22-103, P22-170, P22-176
it("what a card remembers of its Pickle is the same on every display, and goes with the Pickle", async () => {
  const host = await fakeHost();
  host.add({ id: "a", todoState: { updatedAt: "2026-12-01T00:00:00Z", tasks: [step("completed"), step("in_progress")] } as never });
  const page = startCore(host);
  await listed(page);
  const other = connectInProcess(page.core);
  for (const { client } of [page, other]) client.subscribe("cards", () => {});
  const memory = { planOpen: true, laterAt: "2026-12-01T00:00:00Z", askedAgain: ["kim"], sending: true };
  await run(page, "ui.keepCard", { sessionId: "a", ...memory });
  await settled(page);
  expect([state(page, "cards"), other.client.state("cards")]).toEqual([{ a: memory }, { a: memory }]);
  // The plan ends: it folds, with no card open anywhere.
  host.commit("a", [{ type: "todoSet", todoState: { updatedAt: "2026-12-01T00:01:00Z", tasks: [step("completed")] } } as never]);
  await until("folded", () => other.client.state("cards")?.a?.planOpen === false);
  expect(other.client.state("cards")!.a).toEqual({ ...memory, planOpen: false });
  host.commit("a", [{ type: "metaPatch", patch: { archived: true } } as never]);
  await until("archived", () => state(page, "dock").archived.count === 1);
  await run(page, "session.delete", { sessionId: "a" });
  await until("gone", () => other.client.state("cards")?.a === undefined);
});

// parity: P22-103
it("the lock of a composer whose page went away ends by itself, after any answer would have come", () => {
  vi.useFakeTimers();
  const cards = new CardMemories(() => {});
  cards.keep("a", { sending: true });
  vi.advanceTimersByTime(60_000);
  expect(cards.state().a).toEqual({ sending: true });
  vi.advanceTimersByTime(10_000);
  expect(cards.state().a).toEqual({ sending: false });
});
