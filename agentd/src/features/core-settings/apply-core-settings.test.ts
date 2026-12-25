import { describe, expect, it } from "vitest";
import { applyCoreSettings, applyStoredCoreSettings, type CoreSettingsTargets } from "./apply-core-settings.js";
import type { CoreSettingsValues } from "./schema.js";

const stored: CoreSettingsValues = {
  "mainAgent.model": "openai-codex/gpt-5.5",
  "mainAgent.thinkingLevel": "medium",
  "mainAgent.fastMode": false,
  "pickleAgent.model": "",
  "pickleAgent.thinkingLevel": "automatic",
  "notifications.newPicklesNotifyMainOnCompletion": false,
  "notifications.newPicklesNotifyMacOSOnCompletion": false,
  "mainAgent.displayName": "Picky",
  "mainAgent.disabledBuiltinTools": ["picky_screen_overlay"],
  "mainAgent.taskModelPresets": { fast: { thinking: "high" } },
  "pickleAgent.defaultCwd": "/tmp/pickles",
  "memory.cleanupModel": "",
  "meetingNotes.model": "",
  "pickleAgent.autoName": true,
  "pickleAgent.autoNameModel": "",
  "pickleAgent.autoRoute": false,
  "pickleAgent.autoRouteModel": "",
  "virtualMeeting.model": "",
};

const everyValue = [
  "model:openai-codex/gpt-5.5", "thinking:medium", "fast:false", "name:Picky", "tools:picky_screen_overlay",
  "taskModels:fast", "defaultCwd:/tmp/pickles",
];

function recordingTargets(options: { failModel?: boolean; withoutTasks?: boolean } = {}) {
  const calls: string[] = [];
  const targets: CoreSettingsTargets = {
    mainAgent: {
      setMainAgentModel: async (pattern) => {
        calls.push(`model:${pattern}`);
        if (options.failModel) throw new Error("unknown model");
      },
      setMainAgentThinkingLevel: async (level) => { calls.push(`thinking:${level}`); },
      setMainAgentFastMode: (enabled) => { calls.push(`fast:${enabled}`); },
      setMainAgentDisplayName: (name) => { calls.push(`name:${name}`); },
      setDisabledBuiltinTools: async (names, options) => { calls.push(`${options?.restore ? "restoreTools" : "tools"}:${names.join(",")}`); },
    },
    ...(options.withoutTasks ? {} : { taskModels: { setPresetOverrides: (presets) => { calls.push(`taskModels:${Object.keys(presets).join(",")}`); } } }),
    setDefaultCwd: (cwd) => { calls.push(`defaultCwd:${cwd}`); },
  };
  return { targets, calls };
}

describe("applyCoreSettings", () => {
  // parity: P23-096
  it("applies every value the daemon acts on when there is no previous value", async () => {
    const { targets, calls } = recordingTargets();
    await applyCoreSettings(targets, stored);
    expect(calls).toEqual(everyValue);
  });

  // parity: P20-023
  it("applies only the values an edit changed, and ignores Pickle defaults", async () => {
    const { targets, calls } = recordingTargets();
    const edited = { ...stored, "mainAgent.fastMode": true, "pickleAgent.model": "x/y", "mainAgent.disabledBuiltinTools": ["picky_screen_overlay"] };
    await applyCoreSettings(targets, edited, stored);
    expect(calls).toEqual(["fast:true"]);

    await applyCoreSettings(targets, { ...edited, "mainAgent.disabledBuiltinTools": [], "mainAgent.taskModelPresets": {} }, edited);
    expect(calls).toEqual(["fast:true", "tools:", "taskModels:"]);
  });

  it("keeps applying the other values when one cannot be applied, and skips Tasks on a daemon without them", async () => {
    const failing = recordingTargets({ failModel: true });
    expect(await applyCoreSettings(failing.targets, stored)).toEqual([{ key: "mainAgent.model", message: "unknown model" }]);
    expect(failing.calls).toEqual(everyValue);

    const withoutTasks = recordingTargets({ withoutTasks: true });
    await applyCoreSettings(withoutTasks.targets, stored);
    expect(withoutTasks.calls).toEqual(everyValue.filter((call) => !call.startsWith("taskModels:")));
  });
});

describe("applyStoredCoreSettings", () => {
  it("applies every stored value at startup, the defaults of unset keys included, and nothing on a daemon without the store", async () => {
    const started = recordingTargets();
    await applyStoredCoreSettings({ ready: Promise.resolve(), snapshot: () => ({ revision: 1, settings: stored, unsetKeys: ["mainAgent.fastMode"] }) }, started.targets);
    // The disabled tools are the ones the stored main session was created with: restored, not changed.
    expect(started.calls).toEqual([
      "model:openai-codex/gpt-5.5", "thinking:medium", "fast:false", "name:Picky", "restoreTools:picky_screen_overlay",
      "taskModels:fast", "defaultCwd:/tmp/pickles",
    ]);

    const child = recordingTargets();
    await applyStoredCoreSettings(undefined, child.targets);
    expect(child.calls).toEqual([]);
  });
});
