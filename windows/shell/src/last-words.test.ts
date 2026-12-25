import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LAST_WORDS_MS, LastWords } from "./last-words";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Asks and says when it was done. */
function ask(words: LastWords<string>, pages: string[]) {
  const done = vi.fn();
  void words.from(pages).then(done);
  return done;
}
const settle = () => vi.advanceTimersByTimeAsync(0);

it("waits for the answer of every page, in any order", async () => {
  const asked: string[] = [];
  const words = new LastWords<string>((page) => asked.push(page) > 0);
  const done = ask(words, ["hud", "review"]);
  expect(asked).toEqual(["hud", "review"]);
  words.settle("review");
  await settle();
  expect(done).not.toHaveBeenCalled();
  words.settle("hud");
  await settle();
  expect(done).toHaveBeenCalledOnce();
});

it("does not wait for a page that is not there, and not at all without one", async () => {
  const words = new LastWords<string>((page) => page !== "crashed");
  const none = ask(words, []);
  const crashed = ask(words, ["crashed"]);
  await settle();
  expect([none.mock.calls.length, crashed.mock.calls.length]).toEqual([1, 1]);
});

it("gives a page that says nothing one second", async () => {
  const words = new LastWords<string>(() => true);
  const done = ask(words, ["hung", "hud"]);
  words.settle("hud");
  await vi.advanceTimersByTimeAsync(LAST_WORDS_MS - 1);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toHaveBeenCalledOnce();
  expect(LAST_WORDS_MS).toBe(1_000);
  words.settle("hung");
});
