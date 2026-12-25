import { afterEach, describe, expect, it, vi } from "vitest";
import { connectInProcess } from "./bridge/in-process";
import { CardMemories } from "./card-memory";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "./testing/core-page";
import { until } from "./testing/fake-host";

afterEach(() => { vi.useRealTimers(); });
const step = (status: string) => ({ id: status, content: status, status });

// parity: P21-194, P22-170, P22-176
it("what a card remembers of its Pickle is the same on every display, and goes with the Pickle", async () => {
  const host = await fakeHost();
  host.add({ id: "a", todoState: { updatedAt: "2026-12-01T00:00:00Z", tasks: [step("completed"), step("in_progress")] } as never });
  const page = startCore(host);
  await listed(page);
  const other = connectInProcess(page.core);
  for (const { client } of [page, other]) client.subscribe("cards", () => {});
  const memory = { planOpen: true, laterAt: "2026-12-01T00:00:00Z", askedAgain: ["kim"] };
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

describe("a message of a composer on its way", () => {
  // parity: P22-103
  it("keeps every other one of the Pickle back until it is answered, however long that takes", async () => {
    vi.useFakeTimers();
    const cards = new CardMemories(() => {});
    const sending = () => cards.state().a?.sending;
    // To a Pickle that is being restored: 30 s for it and 60 s for the Host.
    const slow = cards.whileSending("a", () => new Promise<void>((resolve) => { setTimeout(resolve, 90_000); }));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(sending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await slow;
    expect(sending()).toBe(false);
    await expect(cards.whileSending("a", () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(sending()).toBe(false);
  });

  it("ends with the last of two, and brings nothing back of a Pickle that was deleted meanwhile", async () => {
    const cards = new CardMemories(() => {});
    const ends: Array<() => void> = [];
    const send = () => cards.whileSending("a", () => new Promise<void>((resolve) => { ends.push(resolve); }));
    const [first, second] = [send(), send()];
    ends[0]!();
    await first;
    expect(cards.state().a).toEqual({ sending: true });
    cards.forget(["a"]);
    ends[1]!();
    await second;
    expect(cards.state()).toEqual({});
  });

  async function sent(name: "session.send" | "session.schedule", more: object = {}) {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host, { timing: { ...FAST, sessionCommandMs: 20_000 } });
    await listed(page);
    page.client.subscribe("cards", () => {});
    const sender = connectInProcess(page.core);
    const answers: Array<() => void> = [];
    host.answer = (command, reply) => {
      if (command.type !== "followUp" && command.type !== "scheduleMessage") return undefined;
      answers.push(() => reply({ type: "ack", commandId: command.id }));
      return "handled";
    };
    const args = name === "session.send" ? { kind: "followUp", text: "hi", ...more } : { text: "hi", delayMs: 60_000 };
    const outcome = sender.client.command(name, { sessionId: "a", ...args } as never);
    await until("the Host has it", () => answers.length === 1);
    await settled(page);
    return { page, sender, outcome, answer: () => answers[0]!(), lock: () => state(page, "cards").a?.sending };
  }

  // parity: P22-103
  it.each(["session.send", "session.schedule"] as const)("%s: the page that sends goes away or loses its link, and the lock holds until the Host answers, and no longer", async (name) => {
    const { sender, answer, lock } = await sent(name);
    expect(lock()).toBe(true);
    sender.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(lock()).toBe(true);
    answer();
    await until("over", () => lock() === false);
  });

  // parity: P22-103
  it("is known to the page that comes back while it is under way", async () => {
    const { page, sender, answer } = await sent("session.send");
    sender.close();
    const again = connectInProcess(page.core);
    again.client.subscribe("cards", () => {});
    expect(again.client.state("cards")?.a?.sending).toBe(true);
    answer();
    await until("over there too", () => again.client.state("cards")?.a?.sending === false);
  });

  it("is not one that was written elsewhere: the dock's Compact, a review, the inbox", async () => {
    const { answer, outcome, lock } = await sent("session.send", { aside: true });
    expect(lock()).toBeUndefined();
    answer();
    expect(await outcome).toMatchObject({ ok: true });
  });
});
