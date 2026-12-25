/** The windows of one document, with stand-ins that write down what is done to each window. */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppWindows } from "./app-windows";
import type { FromPage } from "./preload/channels";

type Listener = { [Channel in keyof FromPage]?: (value: FromPage[Channel]) => void };

class FakeWindow extends EventEmitter {
  readonly did: string[] = [];
  isMinimizedNow = false;
  isGone = false;

  show(): void { this.did.push("show"); }
  hide(): void { this.did.push("hide"); }
  focus(): void { this.did.push("focus"); }
  restore(): void { this.isMinimizedNow = false; this.did.push("restore"); }
  destroy(): void { this.isGone = true; this.emit("closed"); }
  isDestroyed(): boolean { return this.isGone; }
  isMinimized(): boolean { return this.isMinimizedNow; }
  isVisible(): boolean { return true; }
  setBackgroundColor(): void {}
  getBounds() { return { x: 0, y: 0, width: 1, height: 1 }; }
}

/** `PageWindow` without its page. */
class FakePage {
  readonly window = new FakeWindow();
  readonly sent: string[] = [];
  readonly loaded: string[] = [];
  /** What the shell does when the page says something. */
  listener: Listener = {};

  send(channel: string): void { this.sent.push(channel); }
  async load({ link }: { link: string }): Promise<void> { this.loaded.push(link); }
}

let pages: string;
let windows: AppWindows;
let made: FakePage[];

beforeEach(() => {
  made = [];
  pages = mkdtempSync(join(tmpdir(), "picky-pages-"));
  writeFileSync(join(pages, "review.html"), "");
  const display = { id: 1, label: "One", bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 };
  const screen = { on: () => {}, getAllDisplays: () => [display], getDisplayNearestPoint: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => ({ x: 0, y: 0 }) };
  windows = new AppWindows({
    preload: "preload.cjs", pages, version: "1", screen: screen as never, state: { frame: () => undefined, setFrame: () => {} },
    messages: { add: (page, _name, listener) => { made.find((entry) => entry === (page as unknown))!.listener = listener; } },
    createPage: () => { const page = new FakePage(); made.push(page); return page as never; },
    background: () => "#000000", issue: async () => ({ origin: "http://127.0.0.1:1", link: "http://127.0.0.1:1/in" }), quit: () => {}, log: (() => {}) as never,
  });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(pages, { recursive: true, force: true });
});

const review = (sessionId: string, show?: "branch" | "uncommitted") => windows.showDocument({ kind: "review", sessionId, ...(show ? { show } : {}) });
/** The page answers that it stored everything. */
const left = (page: FakePage): void => page.listener["page:left"]!(null);

// parity: P06-001, P07-001
it("one Pickle has one review window, which a second request brings to the front", async () => {
  await review("a", "uncommitted");
  await review("b");
  expect(made.map(({ window }) => window.did)).toEqual([["show", "focus"], ["show", "focus"]]);
  await review("a", "branch");
  expect(made).toHaveLength(2);
  expect([made[0]!.window.did, made[0]!.loaded, made[1]!.window.did]).toEqual([["show", "focus", "show", "focus"], ["http://127.0.0.1:1/in"], ["show", "focus"]]);
  made[0]!.window.isMinimizedNow = true;
  await review("a");
  expect(made[0]!.window.did.slice(-3)).toEqual(["restore", "show", "focus"]);
  // A closed one is gone: the next request makes another.
  made[0]!.window.destroy();
  await review("a");
  expect(made).toHaveLength(3);
});

// parity: P07-014
it("a quit hides the windows at once and lets each page store its last words before it goes", async () => {
  await review("a");
  await review("b");
  let isClosed = false;
  const closing = windows.close().then(() => { isClosed = true; });
  expect(made.map(({ window, sent }) => [window.did.at(-1), sent.filter((channel) => channel === "page:leave")])).toEqual([["hide", ["page:leave"]], ["hide", ["page:leave"]]]);
  left(made[0]!);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect([isClosed, made.map(({ window }) => window.isGone)]).toEqual([false, [false, false]]);
  left(made[1]!);
  await closing;
  expect(made.map(({ window }) => window.isGone)).toEqual([true, true]);
});

it("a page that does not answer holds a quit up for a second and no longer", async () => {
  await review("a");
  vi.useFakeTimers();
  const closing = windows.close();
  await vi.advanceTimersByTimeAsync(999);
  expect(made[0]!.window.isGone).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(made[0]!.window.isGone).toBe(true);
});
