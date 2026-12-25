import { expect, it, vi } from "vitest";
import { trayMenu, type TrayActions, type TrayState } from "./tray-menu";

const state: TrayState = { language: "en", isDockVisible: true, appearance: "dark", requiresRestart: false };
const last = (part: Partial<TrayState>, quit: TrayActions["quit"] = () => {}) => trayMenu({ ...state, ...part }, { open() {}, setDockVisible() {}, setAppearance() {}, quit }).at(-1)!;

it("quits, or restarts while a setting waits for the next start", () => {
  const quit = vi.fn();
  expect([last({}).label, last({ requiresRestart: true }).label, last({ requiresRestart: true, language: "ko" }).label]).toEqual(["Quit", "Restart", "\uc7ac\uc2dc\uc791"]);
  for (const requiresRestart of [false, true]) (last({ requiresRestart }, quit).click as () => void)();
  expect(quit.mock.calls).toEqual([["quit"], ["restart"]]);
});
