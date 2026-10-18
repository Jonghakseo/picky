import { describe, expect, it } from "vitest";
import { applyCoreSettingsToMainAgent, applyStoredCoreSettings, type MainAgentSettingsPort } from "./main-agent-settings.js";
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
};

function recordingPort(options: { failModel?: boolean } = {}) {
  const calls: string[] = [];
  const port: MainAgentSettingsPort = {
    setMainAgentModel: async (pattern) => {
      calls.push(`model:${pattern}`);
      if (options.failModel) throw new Error("unknown model");
    },
    setMainAgentThinkingLevel: async (level) => { calls.push(`thinking:${level}`); },
    setMainAgentFastMode: (enabled) => { calls.push(`fast:${enabled}`); },
    setMainAgentDisplayName: (name) => { calls.push(`name:${name}`); },
    setDisabledBuiltinTools: async (names, options) => { calls.push(`${options?.restore ? "restoreTools" : "tools"}:${names.join(",")}`); },
  };
  return { port, calls };
}

describe("applyCoreSettingsToMainAgent", () => {
  it("applies every main agent value when there is no previous value", async () => {
    const { port, calls } = recordingPort();
    await applyCoreSettingsToMainAgent(port, stored);
    expect(calls).toEqual(["model:openai-codex/gpt-5.5", "thinking:medium", "fast:false", "name:Picky", "tools:picky_screen_overlay"]);
  });

  it("applies only the values an edit changed, and ignores Pickle defaults", async () => {
    const { port, calls } = recordingPort();
    const edited = { ...stored, "mainAgent.fastMode": true, "pickleAgent.model": "x/y", "mainAgent.disabledBuiltinTools": ["picky_screen_overlay"] };
    await applyCoreSettingsToMainAgent(port, edited, stored);
    expect(calls).toEqual(["fast:true"]);

    await applyCoreSettingsToMainAgent(port, { ...edited, "mainAgent.disabledBuiltinTools": [] }, edited);
    expect(calls).toEqual(["fast:true", "tools:"]);
  });

  it("keeps applying the other values when one cannot be applied", async () => {
    const { port, calls } = recordingPort({ failModel: true });
    await applyCoreSettingsToMainAgent(port, stored);
    expect(calls).toEqual(["model:openai-codex/gpt-5.5", "thinking:medium", "fast:false", "name:Picky", "tools:picky_screen_overlay"]);
  });
});

describe("applyStoredCoreSettings", () => {
  it("applies stored values at startup and does nothing before the app seeded them", async () => {
    const seeded = recordingPort();
    await applyStoredCoreSettings({ ready: Promise.resolve(), snapshot: () => ({ revision: 1, settings: stored }) }, seeded.port);
    // The disabled tools are the ones the stored main session was created with: restored, not changed.
    expect(seeded.calls).toEqual(["model:openai-codex/gpt-5.5", "thinking:medium", "fast:false", "name:Picky", "restoreTools:picky_screen_overlay"]);

    const unseeded = recordingPort();
    await applyStoredCoreSettings({ ready: Promise.resolve(), snapshot: () => ({ revision: 0 }) }, unseeded.port);
    await applyStoredCoreSettings(undefined, unseeded.port);
    expect(unseeded.calls).toEqual([]);
  });
});
