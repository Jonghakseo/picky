/** The windows of one document, with stand-ins that write down what is done to each window. */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppWindows } from "./app-windows";

class FakeWindow extends EventEmitter {
  readonly did: string[] = [];
  isMinimizedNow = false;
  isGone = false;

  show(): void { this.did.push("show"); }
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
  readonly loaded: string[] = [];

  send(): void {}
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
    preload: "preload.cjs", pages, version: "1", screen: screen as never, state: { frame: () => undefined, setFrame: () => {} } as never,
    messages: { add: () => {} },
    newPage: () => { const page = new FakePage(); made.push(page); return page as never; },
    background: () => "#000000", issue: async () => ({ origin: "http://127.0.0.1:1", link: "http://127.0.0.1:1/in" }), quit: () => {}, log: (() => {}) as never,
  });
});
afterEach(() => {
  rmSync(pages, { recursive: true, force: true });
});

const review = (sessionId: string, show?: "branch" | "uncommitted") => windows.showDocument({ kind: "review", sessionId, ...(show ? { show } : {}) });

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
