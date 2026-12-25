/** The dock's window when the user hides the dock, on a stand-in for Electron. */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HudWindows } from "./hud-windows";
import { PageMessages } from "./page-windows";
import type { Foreground } from "./pointer";
import { StateFile } from "./state-file";
import { made, screenOf } from "./testing/electron";

// parity: P07-171
it("a hidden dock keeps its page, so a card and the panel beside it are there again when it shows", async () => {
  const log = (): void => {};
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const display = { id: 1, label: "One", bounds: area, workArea: area, scaleFactor: 1 };
  const screen = screenOf({ getAllDisplays: () => [display], dipToScreenPoint: (point: object) => point });
  const messages = new PageMessages(new StateFile(join(tmpdir(), "picky-hud-windows-none.json"), log), log);
  const windows = new HudWindows({ preload: "", screen, messages, foreground: {} as Foreground, startPointer: () => ({ setWindows: () => {}, stop: () => {} }), onShown: () => {}, onSessionEnd: () => {}, log });
  await windows.open(async () => ({ origin: "http://127.0.0.1:1", link: "http://127.0.0.1:1/x" }));
  const [hud] = made;
  hud!.webContents.emit("did-finish-load");
  windows.setDockVisibility(() => false);
  windows.setDockVisibility(() => true);
  // The same window with the same document: nothing was closed, and nothing loaded again.
  expect([hud!.seen, hud!.loaded, made.length]).toEqual([["showInactive", "hide", "showInactive"], ["http://127.0.0.1:1/x"], 1]);
});
