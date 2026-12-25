/** The normal windows, on stand-ins for Electron's: where they open, what is kept of them, and when the taskbar button asks for a look. */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppWindows } from "./app-windows";
import type { Rect } from "./geometry";
import { shellPort } from "./product-port";
import { answerCall } from "./shell-port";
import { StateFile } from "./state-file";

const made: FakeWindow[] = [];

/** What the shell uses of a `BrowserWindow`. */
class FakeWindow extends EventEmitter {
  readonly flashes: boolean[] = [];
  visible = false;
  focused = false;
  minimized = false;
  bounds: Rect;

  constructor({ x = 0, y = 0, width = 0, height = 0 }: Partial<Rect>) {
    super();
    this.bounds = { x, y, width, height };
    made.push(this);
  }

  getNativeWindowHandle = () => Buffer.alloc(8);
  setBackgroundColor = () => {};
  isDestroyed = () => false;
  isVisible = () => this.visible;
  isFocused = () => this.focused;
  isMinimized = () => this.minimized;
  isMaximized = () => false;
  getBounds = () => this.bounds;
  getNormalBounds = () => this.bounds;
  show = () => { this.visible = true; };
  focus = () => { this.focused = true; };
  hide = () => { this.visible = false; this.focused = false; };
  flashFrame = (isOn: boolean) => { this.flashes.push(isOn); };
}

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "picky-app-windows-")); made.length = 0; });
afterEach(() => { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }); });

const display = (x: number, width: number, height: number) => ({ id: x, label: "", scaleFactor: 1, bounds: { x, y: 0, width, height }, workArea: { x, y: 0, width, height } });
/** Another start of the shell on the same folder. */
function start(displays = [display(0, 1920, 1040)]) {
  const windows = new AppWindows({
    preload: "", pages: folder, version: "", messages: { add() {} }, newPage: ({ window }) => ({ window: new FakeWindow(window), send() {}, load: () => Promise.resolve() }) as never, state: new StateFile(join(folder, "state.json"), () => {}),
    screen: { on() {}, getAllDisplays: () => displays, getCursorScreenPoint: () => ({ x: 1, y: 1 }), getDisplayNearestPoint: () => displays[0], getDisplayMatching: () => displays[0] } as never,
    background: () => "#000000", issue: () => Promise.resolve({ origin: "http://127.0.0.1:1", link: "http://127.0.0.1:1/x" }), quit() {}, log() {},
  });
  const port = shellPort({ windows, system: {}, dialogs: {}, notices: {} } as never);
  /** As client-core asks for it, over the pipe. */
  const call = (method: string, args: unknown) => answerCall(port, { type: "call", method, args } as Parameters<typeof answerCall>[1], () => {});
  return { call };
}

// parity: P10-182
it("the Hub opens where it was left, and on the nearest display when that place is gone", async () => {
  vi.useFakeTimers();
  const beside = [display(0, 1920, 1040), display(1920, 1920, 1040)];
  const first = start(beside);
  await first.call("openWindow", { kind: "hub" });
  // Nothing was kept yet: its own size, in the middle.
  expect(made[0]!.bounds).toEqual({ x: 450, y: 140, width: 1020, height: 760 });
  made[0]!.bounds = { x: 2400, y: 90, width: 1200, height: 800 };
  made[0]!.emit("move");
  await vi.advanceTimersByTimeAsync(1_000);
  const second = start(beside);
  await second.call("openWindow", { kind: "hub" });
  expect(made[1]!.bounds).toEqual({ x: 2400, y: 90, width: 1200, height: 800 });
  const third = start();
  await third.call("openWindow", { kind: "hub" });
  expect(made[2]!.bounds).toEqual({ x: 720, y: 90, width: 1200, height: 800 });
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-076, P24-084
it("the button of the open Hub flashes when client-core asks, unless the user is in the window or it is closed", async () => {
  const { call } = start();
  await call("requestAttention", { isWanted: true });
  expect(made).toEqual([]);
  await call("openWindow", { kind: "hub" });
  const [hub] = made;
  await call("requestAttention", { isWanted: true });
  expect(hub!.flashes).toEqual([]);
  hub!.focused = false;
  await call("requestAttention", { isWanted: true });
  await call("requestAttention", { isWanted: false });
  // A minimized window still has its button.
  hub!.minimized = true;
  await call("requestAttention", { isWanted: true });
  expect(hub!.flashes).toEqual([true, false, true]);
  hub!.hide();
  await call("requestAttention", { isWanted: true });
  expect(hub!.flashes).toHaveLength(3);
});
