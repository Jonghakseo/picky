import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LAST_WORDS_MS, LastWords } from "./last-words";
import { endWith } from "./quit";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Picky with two windows; what happened to it, in order. */
function picky() {
  const did: string[] = [];
  const app = Object.assign(new EventEmitter(), { exit: () => { did.push("exit"); } });
  const words = new LastWords<string>((page) => did.push(`ask ${page}`) > 0);
  endWith(app as never, {
    flush: () => words.from(["hud", "review"]),
    detach: () => { did.push("detach"); },
    close: () => { did.push("destroy"); },
    stop: async () => { did.push("stop"); },
  }, () => {});
  const quit = () => { const event = { preventDefault: vi.fn() }; app.emit("before-quit", event); return event.preventDefault; };
  return { did, words, quit, app };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

// parity: P22-097, P07-014
it("destroys the windows only when every page has handed over what was typed last, then ends client-core", async () => {
  const { did, words, quit } = picky();
  expect(quit()).toHaveBeenCalledOnce();
  await settle();
  words.settle("hud");
  await settle();
  expect(did).toEqual(["ask hud", "ask review"]);
  words.settle("review");
  await settle();
  expect(did).toEqual(["ask hud", "ask review", "detach", "destroy", "stop", "exit"]);
});

// parity: P22-097, P07-014
it("does not wait longer than a second for a page that hangs", async () => {
  const { did, quit } = picky();
  quit();
  await vi.advanceTimersByTimeAsync(LAST_WORDS_MS - 1);
  expect(did).not.toContain("destroy");
  await vi.advanceTimersByTimeAsync(1);
  expect(did.slice(2)).toEqual(["detach", "destroy", "stop", "exit"]);
});

it("quits once, however often it is asked to, and not with its last window", async () => {
  const { did, words, quit, app } = picky();
  app.emit("window-all-closed");
  expect(did).toEqual([]);
  quit();
  quit();
  words.settle("hud");
  words.settle("review");
  await settle();
  expect(did.filter((step) => step === "exit" || step === "ask hud")).toEqual(["ask hud", "exit"]);
});
