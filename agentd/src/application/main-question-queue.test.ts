import { describe, expect, it } from "vitest";
import type { PickyExtensionUiRequest } from "../protocol.js";
import { MainQuestionQueue, type MainQuestionOutcome, type MainQuestionPort } from "./main-question-queue.js";

/** The main agent's one pending question, as `MainAgentCoordinator` keeps it. */
class FakeMain implements MainQuestionPort {
  pending?: { id: string; settle?: (outcome: MainQuestionOutcome) => void };
  shown: string[] = [];
  private waiters: Array<() => void> = [];

  postMainQuestion(request: PickyExtensionUiRequest): Promise<MainQuestionOutcome> {
    if (this.pending) return Promise.resolve({ displaced: true });
    this.shown.push(request.id);
    return new Promise((resolve) => { this.pending = { id: request.id, settle: resolve }; });
  }
  whenNoMainQuestion(): Promise<void> {
    return this.pending ? new Promise((resolve) => { this.waiters.push(resolve); }) : Promise.resolve();
  }
  withdrawMainQuestion(requestId: string): void {
    if (this.pending?.id === requestId) this.end({ displaced: true });
  }
  /** A client answered the pending question. */
  answer(value: unknown): void { this.end({ answered: value }); }
  /** The turn ended, or Pi's own question went away: the place is free again. */
  end(outcome: MainQuestionOutcome = { displaced: true }): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.settle?.(outcome);
    for (const release of this.waiters.splice(0)) release();
  }
  /** Pi's own question takes the place: ours loses it without the place becoming free. */
  piAsks(id: string): void {
    const ours = this.pending;
    this.pending = { id };
    ours?.settle?.({ displaced: true });
  }
}

const tick = (ms = 5): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
let seq = 0;
const question = (name: string) => (): PickyExtensionUiRequest => ({ id: `${name}-${(seq += 1)}`, sessionId: "picky", method: "askUserQuestion", questions: [], createdAt: "2026-11-14T00:00:00.000Z" });

describe("a question that does not belong to the main turn", () => {
  it("resolves with the answer a client sent, a person's no included", async () => {
    const main = new FakeMain();
    const queue = new MainQuestionQueue(main, { retryDelayMs: 1 });
    const yes = queue.ask(question("a"));
    await tick();
    main.answer({ value: { scope: "once" } });
    await expect(yes).resolves.toEqual({ value: { scope: "once" } });

    const no = queue.ask(question("b"));
    await tick();
    main.answer({ cancelled: true });
    await expect(no).resolves.toEqual({ cancelled: true });
  });

  it("waits while another question is pending and is shown when that one is settled", async () => {
    const main = new FakeMain();
    main.piAsks("pi-question");
    const queue = new MainQuestionQueue(main, { retryDelayMs: 1 });
    const answer = queue.ask(question("task"));
    await tick();
    expect(main.shown).toEqual([]);

    main.end();
    await tick();
    expect(main.shown).toHaveLength(1);
    main.answer({ value: { scope: "once" } });
    await expect(answer).resolves.toEqual({ value: { scope: "once" } });
  });

  it("is asked again under a new id when the main turn took its place or ended, instead of counting as a refusal", async () => {
    const main = new FakeMain();
    const queue = new MainQuestionQueue(main, { retryDelayMs: 1 });
    let settled = false;
    const answer = queue.ask(question("task")).then((value) => { settled = true; return value; });
    await tick();
    main.piAsks("pi-question");
    await tick();
    expect(settled).toBe(false);
    main.end();
    await tick();
    // Shown again, then the turn is cancelled under it, and it comes back once more.
    main.end();
    await tick();
    expect(settled).toBe(false);
    expect(main.shown).toHaveLength(3);
    expect(new Set(main.shown).size).toBe(3);

    main.answer({ value: { scope: "always" } });
    await expect(answer).resolves.toEqual({ value: { scope: "always" } });
  });

  it("asks one at a time, in the order they came", async () => {
    const main = new FakeMain();
    const queue = new MainQuestionQueue(main, { retryDelayMs: 1 });
    const first = queue.ask(question("first"));
    const second = queue.ask(question("second"));
    await tick();
    expect(main.shown.map((id) => id.split("-")[0])).toEqual(["first"]);

    main.answer({ value: 1 });
    await expect(first).resolves.toEqual({ value: 1 });
    await tick();
    expect(main.shown.map((id) => id.split("-")[0])).toEqual(["first", "second"]);
    main.answer({ value: 2 });
    await expect(second).resolves.toEqual({ value: 2 });
  });

  it("is taken off the screen and ends when its caller gives up, whether it was shown or still waiting", async () => {
    const main = new FakeMain();
    const queue = new MainQuestionQueue(main, { retryDelayMs: 1 });
    const shown = new AbortController();
    const waiting = new AbortController();
    const first = queue.ask(question("first"), shown.signal);
    const second = queue.ask(question("second"), waiting.signal);
    await tick();

    waiting.abort();
    shown.abort();
    await expect(first).resolves.toEqual({ cancelled: true });
    await expect(second).resolves.toEqual({ cancelled: true });
    expect(main.pending).toBeUndefined();
    expect(main.shown.map((id) => id.split("-")[0])).toEqual(["first"]);
  });
});
