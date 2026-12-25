/** Where the shell opens the windows of reports and tool histories, on a stand-in for Electron: what Electron is asked for is what the user gets. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppWindows } from "./app-windows";
import type { Rect } from "./geometry";
import { PageMessages } from "./page-messages";
import { newAppPage } from "./page-windows";
import { StateFile } from "./state-file";
import { ipcMain, made, screenOf, type BrowserWindow } from "./testing/electron";

let folder: string;
beforeEach(() => {
  vi.useFakeTimers();
  made.length = 0;
  folder = mkdtempSync(join(tmpdir(), "picky-app-windows-"));
  for (const page of ["report", "tool-history", "review"]) writeFileSync(join(folder, `${page}.html`), "");
});
afterEach(() => {
  vi.useRealTimers();
  ipcMain.removeAllListeners();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** The shell as it starts: what it remembers is in its file. */
function start(workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 }) {
  const log = (): void => {};
  const state = new StateFile(join(folder, "shell.json"), log);
  const screen = screenOf(workArea);
  let background = "#1A1D21";
  const windows = new AppWindows({ preload: "", pages: folder, version: "1", screen, state, messages: new PageMessages(state, log, { ipc: ipcMain, openExternal: async () => {} }), newPage: (options) => newAppPage(options, log), background: () => background, issue: async () => ({ origin: "http://127.0.0.1:1", link: "http://127.0.0.1:1/x" }), quit: () => {}, log });
  const open = async (kind: "report" | "toolHistory" | "review", sessionId: string): Promise<BrowserWindow> => {
    await windows.showDocument({ kind, sessionId });
    return made.at(-1)!;
  };
  return { windows, open, paint: (color: string) => { background = color; windows.repaint(); } };
}
const frame = ({ options: { x, y, width, height } }: BrowserWindow): Rect => ({ x: x!, y: y!, width: width!, height: height! });

// parity: P07-184
it("a first report opens at the top right, 860 by 680 and 24 in, and is never smaller than 620 by 420", async () => {
  const report = await start().open("report", "a");
  expect(frame(report)).toEqual({ x: 1920 - 860 - 24, y: 24, width: 860, height: 680 });
  expect([report.options.minWidth, report.options.minHeight]).toEqual([620, 420]);
  expect(frame(await start({ x: 100, y: 40, width: 800, height: 600 }).open("report", "a"))).toEqual({ x: 124, y: 64, width: 752, height: 552 });
});

// parity: P07-183
it("a Pickle has one report window, however many of its messages are opened", async () => {
  const { open } = start();
  const first = await open("report", "a");
  expect([await open("report", "a"), await open("report", "b")].map((window) => window === first)).toEqual([true, false]);
  expect(made).toHaveLength(2);
});

it("a first tool history opens at the top right as well, 900 by 720", async () => {
  const history = await start().open("toolHistory", "a");
  expect([frame(history), history.options.minWidth, history.options.minHeight]).toEqual([{ x: 1920 - 900 - 24, y: 24, width: 900, height: 720 }, 620, 420]);
});

// parity: P07-185
it("the next report window opens where the last one was moved or resized to, also after a restart", async () => {
  const before = start();
  const first = await before.open("report", "a");
  first.drag({ x: 200, y: 150, width: 700, height: 500 });
  vi.advanceTimersByTime(1_000);
  first.close();
  expect(frame(await before.open("report", "b"))).toEqual({ x: 200, y: 150, width: 700, height: 500 });
  const after = start();
  const next = await after.open("report", "c");
  expect(frame(next)).toEqual({ x: 200, y: 150, width: 700, height: 500 });
  // Closed at once after a move.
  next.drag({ x: 260, width: 720 });
  next.close();
  expect(frame(await start().open("report", "a"))).toEqual({ x: 260, y: 150, width: 720, height: 500 });
});

// parity: P07-186
it("a Pickle's report window returns to its own place in this run, and a new one steps aside until no corner lies on another", async () => {
  const { open } = start();
  const a = await open("report", "a");
  const b = await open("report", "b");
  const c = await open("report", "c");
  const { x, y, ...size } = frame(a);
  expect([frame(b), frame(c)]).toEqual([{ x: x + 28, y: y + 28, ...size }, { x: x + 56, y: y + 56, ...size }]);
  a.drag({ x: 100, y: 100 });
  b.drag({ x: 500, y: 200 });
  vi.advanceTimersByTime(1_000);
  a.close();
  // The last one moved was b's: a returns to its own place, and a new one stands beside b.
  expect(frame(await open("report", "a"))).toEqual({ x: 100, y: 100, ...size });
  expect(frame(await open("report", "d"))).toEqual({ x: 528, y: 228, ...size });
  // Four points beside the saved place, which was not written yet, still counts as on it.
  made.filter((window) => window !== b).forEach((window) => window.close());
  b.drag({ x: 504, y: 204 });
  expect(frame(await open("report", "e"))).toEqual({ x: 528, y: 228, ...size });
});

it("a report window whose place is gone with its display comes back onto the one that is left", async () => {
  const wide = start({ x: 0, y: 0, width: 3000, height: 1040 });
  (await wide.open("report", "a")).drag({ x: 2500 });
  vi.advanceTimersByTime(1_000);
  expect(frame(await start().open("report", "a"))).toEqual({ x: 1060, y: 24, width: 860, height: 680 });
});

it("a maximized report comes back maximized, over the place it had", async () => {
  const { open } = start();
  const first = await open("report", "a");
  first.maximize();
  first.close();
  const again = await open("report", "a");
  expect([again.isMaximized(), frame(again)]).toEqual([true, frame(first)]);
});

// parity: P07-187
it("a report's first row is its title bar, with the system's buttons in it, in the colors of the appearance", async () => {
  const { open, paint } = start();
  const report = await open("report", "a");
  expect([report.options.titleBarStyle, report.options.titleBarOverlay]).toEqual(["hidden", { color: "#00000000", symbolColor: "#FFFFFF", height: 38 }]);
  paint("#F7F7F7");
  expect(report.overlays.at(-1)).toEqual({ color: "#00000000", symbolColor: "#000000", height: 38 });
  const review = await open("review", "a");
  expect([review.options.titleBarStyle, review.overlays]).toEqual([undefined, []]);
});

it("a closed Hub is only hidden and comes back as it was, until Picky quits", async () => {
  const { windows } = start();
  await windows.showHub();
  const [hub] = made;
  hub!.close();
  expect([hub!.isDestroyed(), hub!.isVisible()]).toEqual([false, false]);
  await windows.showHub();
  expect([made.length, hub!.isVisible(), hub!.loaded.length]).toEqual([1, true, 1]);
  windows.close();
  expect(hub!.isDestroyed()).toBe(true);
});
