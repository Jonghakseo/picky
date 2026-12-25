/** What single settings start with, and what an older or a newer file makes of them (`PickySettings`, `PickyOverlayPreferences`, `PickyBackgroundHostSettings`, `PickyNotificationPreferences`). */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultCoreSettings } from "../core-settings/defaults.js";
import type { AppSettings } from "./catalog.generated.js";
import { applyAppSettingChanges } from "./change-rules.js";
import { readAppSettings } from "./read-settings.js";
import { readNewPickleNotifications } from "./shapes.js";

const support = path.resolve("/support");
const read = (file?: Record<string, unknown>) => readAppSettings(file, { appSupportDir: support, systemLanguages: () => ["en"] });
const settings = (file?: Record<string, unknown>): AppSettings => read(file).settings;

describe("a fresh install", () => {
  // parity: P19-211, P19-212, P20-039, P20-043, P20-049, P20-053
  it("has the Mac's defaults, and an older file that says nothing of them reads the same", () => {
    for (const values of [settings(), settings({ appearance: "light" })]) {
      expect(values).toMatchObject({
        cursor: { showPiCursor: true, enableFollowSpringAnimation: true, enableIdleAnimations: true },
        overlayBubbles: { showUserSpeechRecognitionBubble: true, showPickyResponseBubble: true, responseTextSize: "standard" },
        screenshotQuality: "onePointFive",
        quickInputShortcut: { kind: "doubleTapModifier", modifiers: 262_144 },
        notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true },
        inbox: { arrivalNotices: true },
        chromeAutoAllow: "after5s", deviceControlActionSpeed: "balanced", deviceControlAwayDelay: 5, deviceControlIgnoresKeepAwakeTools: false,
      });
    }
    expect(defaultCoreSettings(support)).toMatchObject({ "notifications.newPicklesNotifyMainOnCompletion": false, "notifications.newPicklesNotifyMacOSOnCompletion": false });
  });
});

describe("a value of another build", () => {
  // parity: P19-213, P20-054
  it("falls back to its default without costing its neighbours or the file", () => {
    const { settings: values, unreadable } = read({
      appearance: "light", chromeAutoAllow: "after42s", deviceControlActionSpeed: "ludicrous", deviceControlAwayDelay: 7,
      overlayBubbles: { showPickyResponseBubble: false, responseTextSize: "gigantic" }, deviceControlIgnoresKeepAwakeTools: true,
    });
    expect(values).toMatchObject({ appearance: "light", chromeAutoAllow: "after5s", deviceControlActionSpeed: "balanced", deviceControlAwayDelay: 5, deviceControlIgnoresKeepAwakeTools: true });
    expect(values.overlayBubbles).toEqual({ showUserSpeechRecognitionBubble: true, showPickyResponseBubble: false, responseTextSize: "standard" });
    expect([...unreadable].sort()).toEqual(["chromeAutoAllow", "deviceControlActionSpeed", "deviceControlAwayDelay"]);
  });

  // parity: P20-034
  it("without a folder for the main agent has the one new Pickles start in, and else the workspace", () => {
    expect(settings({ defaultCwd: "/work" }).mainAgentCwd).toBe("/work");
    expect(settings({ defaultCwd: "/work", mainAgentCwd: "/main" }).mainAgentCwd).toBe("/main");
    expect(settings({}).mainAgentCwd).toBe(path.join(support, "Workspace"));
  });

  // parity: P20-051
  it("with the one old switch for finished Pickles has it for new Pickles, until the newer switches are there", () => {
    expect(readNewPickleNotifications({ notifyOnCompleted: true })).toEqual({ notifyMainOnCompletionForNewPickles: false, notifyMacOSOnCompletionForNewPickles: true });
    expect(readNewPickleNotifications({ notifyOnCompleted: true, notifyMacOSOnCompletionForNewPickles: false })).toEqual({ notifyMainOnCompletionForNewPickles: false, notifyMacOSOnCompletionForNewPickles: false });
    expect(readNewPickleNotifications(undefined)).toEqual({ notifyMainOnCompletionForNewPickles: false, notifyMacOSOnCompletionForNewPickles: false });
  });

  // parity: P19-207
  it("says nothing of background work unless the user chose it: an old unmarked off is no choice", () => {
    expect([settings().backgroundHost, settings({ backgroundHost: { enabled: false } }).backgroundHost]).toEqual([{}, {}]);
    const off = applyAppSettingChanges(settings(), [{ path: ["backgroundHost", "enabled"], value: false }]);
    expect(settings({ backgroundHost: off.backgroundHost }).backgroundHost).toEqual({ enabled: false, userChose: true });
  });
});
