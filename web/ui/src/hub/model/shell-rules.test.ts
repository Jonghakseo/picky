/** Rules around the pages: widths, the window's place, dialogs, quitting, the Dock row, updates. */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { dockRow, isDockVisible, withDockVisible } from "./dock-control";
import { columnCount, contentWidth, stacksRows } from "./layout";
import { movedRow, typedRow } from "./list-keys";
import { createModalHost } from "./modal-host";
import { quitChoices, quitDialogBodyKey, quitDialogTitleKey } from "./quit";
import { checkTime, updateButton, updateSidebarRow, updateStatusText, type UpdateState } from "./update-status";
import { centeredFrame, fullScreenDisplays, presentationDisplay, relocates } from "./window";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

describe("layout widths (PickyHubGridPolicy, PickyHubSettingsLayout)", () => {
  // parity: P10-219, P12-137, P12-139
  it("keeps the column within 780 points and never leaves one card alone", () => {
    expect([contentWidth(830), contentWidth(570), contentWidth(1_400), contentWidth(20)]).toEqual([770, 510, 780, 0]);
    expect([columnCount(640), columnCount(639), columnCount(459)]).toEqual([3, 2, 1]);
    expect([4, 5, 6, 7, 1].map((itemCount) => columnCount(770, { itemCount }))).toEqual([2, 3, 3, 3, 1]);
    expect(columnCount(500, { minimumCardWidth: 280, spacing: 16 })).toBe(1);
    expect(columnCount(770, { maximum: 2 })).toBe(2);
  });

  // parity: P10-012, P12-166
  it("puts a row's control under the label below 560 points times the font scale", () => {
    expect([stacksRows(560, 1), stacksRows(559, 1), stacksRows(700, 1.3), stacksRows(728, 1.3)]).toEqual([false, true, true, false]);
  });
});

describe("the window's place (PickyHubWindowController, PickyHubPresentationDisplayPolicy)", () => {
  const displays = ["1", "2", "3"].map((id, index) => ({ id, bounds: { x: index * 1_000, y: 0, width: 1_000, height: 800 } }));
  const covering = (id: string) => displays.find((display) => display.id === id)!.bounds;

  // parity: P10-181
  it("opens centered at 1020 by 760, smaller on a smaller display", () => {
    expect(centeredFrame({ x: 100, y: 0, width: 2_020, height: 1_160 })).toEqual({ x: 600, y: 200, width: 1_020, height: 760 });
    expect(centeredFrame({ x: 0, y: 40, width: 900, height: 700 })).toEqual({ x: 0, y: 40, width: 900, height: 700 });
  });

  // parity: P10-188
  it("avoids a display that another app covers whole", () => {
    const choose = (requested: string | undefined, current: string | undefined, ...covered: string[]) => presentationDisplay({ ...(requested ? { requested } : {}), ...(current ? { current } : {}), displays, otherWindows: covered.map(covering) });
    expect(choose("2", "1")).toBe("2");
    expect(choose("2", "3", "2")).toBe("3");
    expect(choose("2", "2", "2")).toBe("1");
    expect(choose("2", undefined, "1", "2", "3")).toBe("2");
    expect(choose(undefined, "1")).toBeUndefined();
    // A maximized window leaves the taskbar.
    expect(fullScreenDisplays(displays, [{ x: 0, y: 0, width: 1_000, height: 752 }]).size).toBe(0);
  });

  // parity: P10-187
  it("moves only a closed window, or one left behind a full screen app", () => {
    const open = { isVisible: true, isMinimized: false, isOnActiveSpace: true };
    expect(relocates(open, "1", "1")).toBe(false);
    expect(relocates({ ...open, isVisible: false, isMinimized: true }, "1", "1")).toBe(false);
    expect(relocates({ ...open, isVisible: false }, "1", "1")).toBe(true);
    expect(relocates({ ...open, isOnActiveSpace: false }, "1", "2")).toBe(true);
  });
});

describe("one dialog at a time (PickyHubModalHost)", () => {
  const log: string[] = [];
  const dialog = (label: string, more = {}) => ({ label, content: () => null, onWillDismiss: () => void log.push(`${label} will`), onDismiss: () => void log.push(`${label} did`), ...more });

  // parity: P12-161, P12-157
  it("cleans up a replaced dialog without giving the focus back for it", () => {
    log.length = 0;
    const host = createModalHost();
    host.present(dialog("one"));
    const two = host.present(dialog("two"));
    expect(host.presentation.value?.label).toBe("two");
    host.finished(1);
    host.dismiss(1);
    expect(host.presentation.value?.label).toBe("two");
    host.dismiss(two);
    expect(log).toEqual(["one will", "two will"]);
    host.finished(two);
    host.finished(two);
    expect(log).toEqual(["one will", "two will", "two did"]);
  });

  // parity: P12-159
  it("goes back on Esc when the dialog asks for it, and a busy one stays", () => {
    log.length = 0;
    const host = createModalHost();
    host.present(dialog("back", { onRequestDismiss: () => void log.push("went back") }));
    host.requestDismiss();
    expect([host.presentation.value?.label, ...log]).toEqual(["back", "went back"]);
    let isBusy = true;
    host.dismiss();
    const id = host.present(dialog("busy", { canDismiss: () => !isBusy }));
    host.requestDismiss();
    expect(host.present(dialog("other"))).toBe(id);
    expect(host.presentation.value?.label).toBe("busy");
    isBusy = false;
    host.requestDismiss();
    expect(host.presentation.value).toBeUndefined();
  });
});

describe("the sidebar's foot (PickyHubSidebarFooter)", () => {
  // parity: P10-214
  it("offers what to end, and says what goes on running", () => {
    const state = (requiresRestart: boolean, hostRunsInBackground: boolean) => ({ requiresRestart, hostRunsInBackground });
    expect(quitChoices(state(false, false))).toEqual(["quit"]);
    expect(quitChoices(state(true, false))).toEqual(["restart"]);
    expect(quitChoices(state(false, true))).toEqual(["quitKeepingBackground", "quitStoppingBackground"]);
    expect(quitChoices(state(true, true))).toEqual(["quitKeepingBackground", "restart", "quitStoppingBackground"]);
    expect([state(false, false), state(true, false), state(false, true), state(true, true)].map(quitDialogBodyKey)).toEqual(["footer.quit.body", "footer.restart.body", "footer.quit.backgroundBody", "footer.restart.backgroundBody"]);
    expect(quitDialogTitleKey(state(true, true))).toBe("footer.restart.title");
  });

  // parity: P10-212
  it("lists displays when there are several, else shows or hides the dock", () => {
    const shown = { defaultVisible: true, byDisplay: {} };
    expect(dockRow([1, 2], shown, "1").titleKey).toBe("hub.dock.control");
    expect(dockRow([1], shown, "1").titleKey).toBe("footer.dock.hide");
    const hidden = withDockVisible(shown, "1", false);
    expect(hidden.byDisplay).toEqual({ 1: false });
    expect(dockRow([1], hidden, "1").titleKey).toBe("footer.dock.show");
    expect([isDockVisible(hidden, "1"), isDockVisible(hidden, "2"), isDockVisible(hidden, undefined)]).toEqual([false, true, true]);
    // Back at the default, the display has no entry of its own.
    expect(withDockVisible(hidden, "1", true).byDisplay).toEqual({});
  });

  // parity: P10-211, P10-025, P10-026
  it("names the update button by what it does, and a finished check by its result", () => {
    const state = (part: Partial<UpdateState>): UpdateState => ({ currentVersion: "1.2", ...part });
    expect(updateSidebarRow(state({ action: "checkForUpdates" }))).toEqual({ titleKey: "hub.settings.checkUpdates.action", icon: "arrow.down.circle", tone: "neutral", isBusy: false, isEnabled: true });
    expect(updateSidebarRow(state({ status: { kind: "checking" } }))).toMatchObject({ titleKey: "hub.dashboard.update.checking.button", isBusy: true, isEnabled: false });
    expect(updateSidebarRow(state({ status: { kind: "upToDate" }, action: "checkForUpdates" }))).toMatchObject({ titleKey: "hub.sidebar.update.upToDate", icon: "checkmark.circle.fill", tone: "success" });
    expect(updateSidebarRow(state({ status: { kind: "available", version: "2" }, action: "startUpdate" }))).toMatchObject({ titleKey: "hub.update.button.install", tone: "neutral" });
    expect(updateButton(state({ status: { kind: "checkFailed" }, action: "checkForUpdates" }))).toEqual({ titleKey: "hub.common.retry", isPrimary: false, isEnabled: true });
    expect(updateButton(state({ status: { kind: "checkFailed" } }))).toMatchObject({ titleKey: "hub.settings.checkUpdates.action", isEnabled: false });
    expect(updateButton(state({ status: { kind: "ready", version: "2" }, action: "installReadyUpdate" }))).toEqual({ titleKey: "hub.dashboard.update.install", isPrimary: true, isEnabled: true });
    expect(updateStatusText({ kind: "available", version: "2.0" }, "1.2", 0)).toBe("2.0 is available");
    expect(updateStatusText({ kind: "upToDate" }, "1.2", 0)).toBe("Up to date \u00b7 1.2");
    const at = new Date(2026, 4, 6, 15, 7).getTime();
    expect(checkTime(at, at + 1_000).replace(/\s/g, " ")).toBe("3:07 PM");
    expect(checkTime(at, at + 86_400_000).replace(/\s/g, " ")).toBe("May 6, 2026, 3:07 PM");
  });
});

describe("the keyboard in an open menu", () => {
  const rows = [{ title: "Apple" }, { title: "Banana", disabled: true }, { title: "Blueberry" }, { title: "bread" }];

  // parity: P12-142
  it("steps over rows that cannot be chosen, and finds a row by its first letters", () => {
    expect([movedRow(rows, 0, "ArrowDown"), movedRow(rows, 2, "ArrowUp"), movedRow(rows, 3, "ArrowDown"), movedRow(rows, -1, "ArrowUp"), movedRow(rows, 2, "Home"), movedRow(rows, 0, "End"), movedRow(rows, 0, "x")]).toEqual([2, 0, 3, 3, 0, 3, undefined]);
    expect([typedRow(rows, 0, "b"), typedRow(rows, 2, "b"), typedRow(rows, 3, "b"), typedRow(rows, 2, "br"), typedRow(rows, 0, "z")]).toEqual([2, 3, 2, 3, undefined]);
  });
});
