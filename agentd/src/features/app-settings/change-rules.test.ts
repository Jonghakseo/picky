import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AppSettings } from "./catalog.generated.js";
import { applyAppSettingChanges, type AppSettingChange, type ChangeEffects } from "./change-rules.js";
import { readAppSettings } from "./read-settings.js";
import { SHORTCUT_MODIFIERS } from "./shapes.js";

const fresh = readAppSettings(undefined, { appSupportDir: path.resolve("/support"), systemLanguages: () => ["en"] }).settings;
const set = (settingPath: string[], value: unknown, effects?: ChangeEffects, from: AppSettings = fresh): AppSettings => applyAppSettingChanges(from, [{ path: settingPath, value }], effects);
const mac: ChangeEffects = { platform: "darwin", homeDir: "/Users/ada", isDirectory: (folder) => folder === "/Users/ada/Work", isExecutable: (file) => file === "/Users/ada/bin/pi" };
const windows: ChangeEffects = {
  platform: "win32", env: {}, homeDir: "C:\\Users\\ada",
  isDirectory: (folder) => folder === "C:\\Users\\ada\\Work", isExecutable: (file) => file.toLowerCase() === "c:\\tools\\pi.cmd",
};

describe("changing a setting", () => {
  // `PickySettings.normalizedPaths()`: `copy.groqSTTModel = groqSTTModel.trimmingCharacters(in: .whitespacesAndNewlines)`, and
  // `if copy.edgeTTSVoice.isEmpty { copy.edgeTTSVoice = "ko-KR-SunHiNeural" }`.
  // parity: P20-007, P20-015
  it("saves typed text without the white space around it, and an empty Edge voice as the default one", () => {
    expect(set(["groqSTTModel"], " whisper \n").groqSTTModel).toBe("whisper");
    expect(set(["edgeTTSVoice"], "  ").edgeTTSVoice).toBe("ko-KR-SunHiNeural");
  });

  // `PickyFontScales.clamped`: `(value * 10).rounded() / 10` in 0.7...2.5, `clampedApp` in 0.9...1.3; `PickyHUDCardSize.clamped`:
  // 360...10_000 by 320...10_000; `PickyRemoteAccessSettings.clampedPort`: `portRange.contains(value) ? value : defaultPort`.
  // parity: P20-065
  it("moves a number outside its range to the value the Mac saves", () => {
    expect(set(["fontScales", "terminal"], 1.26).fontScales).toEqual({ markdownReport: 1, terminal: 1.3, app: 1 });
    expect(set(["fontScales", "app"], 2).fontScales.app).toBe(1.3);
    expect(set(["hudCardSizes", "42"], { width: 20_000, height: 100.4 }).hudCardSizes).toEqual({ 42: { width: 10_000, height: 320 } });
    expect(set(["remoteAccess", "port"], 80).remoteAccess.port).toBe(17_640);
    expect(set(["remoteAccess", "port"], 1_024).remoteAccess.port).toBe(1_024);
  });

  // `PickyShortcutSpec.isValid`.
  it("takes only a shortcut that can fire", () => {
    const { control, option, shift } = SHORTCUT_MODIFIERS;
    expect(set(["pushToTalkShortcut"], { kind: "modifierCombo", modifiers: 0, keyCode: 96 }).pushToTalkShortcut).toEqual({ kind: "modifierCombo", modifiers: 0, keyCode: 96 });
    // The side bits `deviceIndependentFlagsMask` leaves out are not kept.
    expect(set(["quickInputShortcut"], { kind: "doubleTapModifier", modifiers: shift + 2 }).quickInputShortcut).toEqual({ kind: "doubleTapModifier", modifiers: shift });
    for (const unusable of [{ kind: "modifierCombo", modifiers: 0 }, { kind: "doubleTapModifier", modifiers: control + option }, { kind: "physicalModifierChord", physicalKeys: ["leftCommand"] }]) {
      expect(() => set(["pushToTalkShortcut"], unusable), JSON.stringify(unusable)).toThrow(expect.objectContaining({ code: "appSettingsInvalidValue" }));
    }
  });

  // `PickyVoiceProviderSelection.cases(for:)`.
  it("offers each speech direction only the providers that can serve it", () => {
    expect(set(["sttProvider"], "groq").sttProvider).toBe("groq");
    expect(set(["ttsProvider"], "edge").ttsProvider).toBe("edge");
    expect(() => set(["sttProvider"], "edge")).toThrow(/cannot transcribe/);
    expect(() => set(["ttsProvider"], "groq")).toThrow(/cannot speak/);
  });

  // `PickyBackgroundHostSettings`: `enabled` has a setter that records the user's choice.
  it("records the background switch as the user's own choice", () => {
    expect(set(["backgroundHost", "enabled"], false).backgroundHost).toEqual({ enabled: false, userChose: true });
  });

  // parity: P20-089
  it("edits one entry of a setting, adds a display's first one, and removes only what it names", () => {
    const pinned = set(["hudDockGroupCollapseByDisplayID", "1", "group-a"], true);
    const both = set(["hudDockGroupCollapseByDisplayID", "2", "group-b"], false, undefined, pinned);
    expect(both.hudDockGroupCollapseByDisplayID).toEqual({ 1: { "group-a": true }, 2: { "group-b": false } });
    const remove = (...steps: string[]): AppSettings => applyAppSettingChanges(both, [{ path: steps, remove: true }]);
    expect(remove("hudDockGroupCollapseByDisplayID", "1").hudDockGroupCollapseByDisplayID).toEqual({ 2: { "group-b": false } });
    expect(remove("hudDockGroupCollapseByDisplayID", "9", "x")).toEqual(both);
  });

  it.each<[string, AppSettingChange]>([
    ["a key of the primary's core settings", { path: ["mainAgentModelPattern"], value: "x/y" }],
    ["a key only a Mac has", { path: ["loginItemChoiceRecorded"], value: true }],
    ["a name every object has", { path: ["constructor"], value: 1 }],
    ["a field the setting does not have", { path: ["cursor", "size"], value: 3 }],
    ["the core half of the notifications", { path: ["notifications", "notifyMainOnCompletionForNewPickles"], value: true }],
    ["a path into a plain value", { path: ["ttsEnabled", "x"], value: true }],
    ["the removal of a field that has to be there", { path: ["cursor", "showPiCursor"], remove: true }],
    ["the removal of a whole setting", { path: ["cursor"], remove: true }],
    ["a theme, which nothing here can check", { path: ["uiTheme"], value: { schemaVersion: 1, colors: {}, images: {} } }],
  ])("refuses %s", (_name, change) => {
    expect(() => applyAppSettingChanges(fresh, [change])).toThrow(expect.objectContaining({ code: expect.stringMatching(/^appSettings(UnknownKey|InvalidValue)$/) }));
  });
});

// `PickySettingsStore.validate` and the path rules of `normalizedPaths()`.
describe("the folders and the Pi program", () => {
  // parity: P20-092, P20-093, P19-193, P20-035
  it("expands ~ and takes only what exists, on macOS and on Windows", () => {
    expect(set(["mainAgentCwd"], "~/Work", mac).mainAgentCwd).toBe("/Users/ada/Work");
    expect(set(["piBinaryPath"], " ~/bin/../bin/pi ", mac).piBinaryPath).toBe("/Users/ada/bin/pi");
    expect(set(["mainAgentCwd"], "~\\Work", windows).mainAgentCwd).toBe("C:\\Users\\ada\\Work");
    expect(set(["piCodingAgentDir"], "/c/Users/ada/Work", windows).piCodingAgentDir).toBe("C:\\Users\\ada\\Work");
    // Windows has no execute bit: `pi` stands for the program file npm installed.
    expect(set(["piBinaryPath"], "C:\\tools\\pi", windows).piBinaryPath).toBe("C:\\tools\\pi");
    for (const effects of [mac, windows]) {
      expect(() => set(["mainAgentCwd"], "~/Gone", effects)).toThrow(expect.objectContaining({ code: "appSettingsInvalidMainFolder", message: expect.stringContaining("Gone") }));
      expect(() => set(["mainAgentCwd"], "", effects)).toThrow(expect.objectContaining({ code: "appSettingsInvalidMainFolder" }));
      expect(() => set(["piCodingAgentDir"], "~/Gone", effects)).toThrow(expect.objectContaining({ code: "appSettingsInvalidPiFolder" }));
      expect(() => set(["piBinaryPath"], "~/Gone", effects)).toThrow(expect.objectContaining({ code: "appSettingsInvalidPiExecutable" }));
    }
  });

  // parity: P19-193, P20-035
  it("takes an empty Pi path as automatic, and does not let a folder that went away block another setting", () => {
    const from = { ...fresh, mainAgentCwd: "/Volumes/gone", piBinaryPath: "/Volumes/gone/pi" };
    expect(set(["piBinaryPath"], "  ", mac, from).piBinaryPath).toBe("");
    expect(set(["ttsEnabled"], false, mac, from)).toEqual({ ...from, ttsEnabled: false });
  });
});
