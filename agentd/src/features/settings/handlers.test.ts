import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CoreSettingsService, type CoreSettingsApplyFailure } from "../core-settings/core-settings-service.js";
import { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import { defaultCoreSettings } from "../core-settings/defaults.js";
import type { CoreSettingsValues } from "../core-settings/schema.js";
import type { EventPayload } from "../slice-contract.js";
import { settingsCommandHandlers } from "./handlers.js";
import { SettingsControlError, type AppPickySettingsRequest } from "./settings-control-broker.js";

const values: CoreSettingsValues = {
  "mainAgent.model": "openai-codex/gpt-5.5",
  "mainAgent.thinkingLevel": "medium",
  "mainAgent.fastMode": false,
  "pickleAgent.model": "",
  "pickleAgent.thinkingLevel": "automatic",
  "notifications.newPicklesNotifyMainOnCompletion": true,
  "notifications.newPicklesNotifyMacOSOnCompletion": false,
  "mainAgent.displayName": "Picky",
  "mainAgent.disabledBuiltinTools": [],
  "mainAgent.taskModelPresets": {},
  "pickleAgent.defaultCwd": "/tmp/pickles",
  "memory.cleanupModel": "",
  "meetingNotes.model": "",
  "pickleAgent.autoName": true,
  "pickleAgent.autoNameModel": "",
  "pickleAgent.autoRoute": false,
  "pickleAgent.autoRouteModel": "",
  "virtualMeeting.model": "",
};
const base = { protocolVersion: PROTOCOL_VERSION } as const;
const socket = {} as WebSocket;
// The Mac app's CLI catalog holds only these keys; it rejects every other key, core keys included.
const appValues: Record<string, unknown> = { "hud.dockVisible": true, "hud.dockSizePreset": "medium", "cursor.visible": false };
const appEntries = [
  { key: "hud.dockVisible", currentValue: true },
  { key: "hud.dockSizePreset", currentValue: "medium" },
  { key: "cursor.visible", currentValue: false },
];

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-settings-handlers-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function harness(options: { seeded?: boolean; appConnected?: boolean; applyFailures?: CoreSettingsApplyFailure[] } = {}) {
  const appRequests: AppPickySettingsRequest[] = [];
  const acks: Array<Record<string, unknown>> = [];
  const broadcast: EventPayload[] = [];
  const defaults = defaultCoreSettings(dir);
  const store = new CoreSettingsStore(join(dir, "settings.json"), defaults);
  if (options.seeded ?? true) await store.seed(values);
  const coreSettings = new CoreSettingsService(store, {
    apply: async () => options.applyFailures ?? [],
    broadcast: (event) => { broadcast.push(event); },
  });
  const handlers = settingsCommandHandlers({
    socket,
    coreSettings,
    settingsControl: {
      request: async (request) => {
        appRequests.push(request);
        if (options.appConnected === false) throw new SettingsControlError("APP_SETTINGS_CONTROL_UNAVAILABLE", "Picky app settings control unavailable");
        if (request.action === "list") return { entries: appEntries };
        const key = request.key ?? "";
        if (!(key in appValues)) throw new SettingsControlError("SETTINGS_KEY_UNKNOWN", `Unknown settings key: ${key}`);
        return { key, value: appValues[key] };
      },
      complete: () => {},
    },
    send: (_socket, event) => {
      if (event.type === "pickySettingsAck") acks.push(event.result as Record<string, unknown>);
    },
  });
  return { handlers, appRequests, acks, broadcast, store, coreSettings, defaults };
}

describe("picky settings commands with daemon-owned core settings", () => {
  it("lists the app's keys and the daemon's core keys in the original order", async () => {
    const { handlers, acks } = await harness();
    await handlers.listPickySettings({ ...base, id: "c1", type: "listPickySettings" });

    const entries = acks[0]?.entries as Array<{ key: string; currentValue: unknown; writable?: boolean }>;
    expect(entries.map((entry) => entry.key)).toEqual([
      "hud.dockVisible", "hud.dockSizePreset",
      "mainAgent.model", "mainAgent.thinkingLevel", "mainAgent.fastMode", "pickleAgent.model", "pickleAgent.thinkingLevel",
      "pickleAgent.autoName", "pickleAgent.autoNameModel", "pickleAgent.autoRoute", "pickleAgent.autoRouteModel", "pickleAgent.defaultCwd",
      "notifications.newPicklesNotifyMainOnCompletion", "notifications.newPicklesNotifyMacOSOnCompletion",
      "memory.cleanupModel", "meetingNotes.model", "virtualMeeting.model",
      "cursor.visible",
    ]);
    expect(entries.find((entry) => entry.key === "mainAgent.model")).toMatchObject({ currentValue: "openai-codex/gpt-5.5", writable: true });
  });

  it("still lists the core keys when the Picky app is not connected", async () => {
    const { handlers, acks } = await harness({ appConnected: false });
    await handlers.listPickySettings({ ...base, id: "c1", type: "listPickySettings" });
    expect((acks[0]?.entries as unknown[]).length).toBe(15);
  });

  it("reads a core key from the daemon without asking the app, and other keys from the app", async () => {
    const { handlers, acks, appRequests } = await harness();
    await handlers.getPickySettings({ ...base, id: "c1", type: "getPickySettings", key: "notifications.newPicklesNotifyMainOnCompletion" });
    expect(acks).toEqual([{ key: "notifications.newPicklesNotifyMainOnCompletion", value: true }]);
    expect(appRequests).toEqual([]);

    await handlers.getPickySettings({ ...base, id: "c2", type: "getPickySettings", key: "cursor.visible" });
    expect(appRequests).toEqual([{ action: "get", key: "cursor.visible", caller: undefined }]);

    // A core key without a CLI entry is not a `picky settings` key; it goes to the app, which rejects it.
    await expect(handlers.getPickySettings({ ...base, id: "c3", type: "getPickySettings", key: "mainAgent.displayName" })).rejects.toMatchObject({ code: "SETTINGS_KEY_UNKNOWN" });
    await expect(handlers.setPickySettings({ ...base, id: "c4", type: "setPickySettings", key: "mainAgent.disabledBuiltinTools", value: [] })).rejects.toMatchObject({ code: "SETTINGS_KEY_UNKNOWN" });
    expect(appRequests.slice(1).map((request) => `${request.action}:${request.key}`)).toEqual(["get:mainAgent.displayName", "set:mainAgent.disabledBuiltinTools"]);
  });

  // parity: P19-197
  it("stores, applies, and broadcasts a core key set, reporting the result the CLI prints", async () => {
    const { handlers, acks, broadcast, appRequests } = await harness();
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "mainAgent.fastMode", value: true, toggle: true });

    expect(acks).toEqual([{ key: "mainAgent.fastMode", value: true, persisted: true, applied: true, restartRequired: false, revision: 2 }]);
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: { ...values, "mainAgent.fastMode": true }, unsetKeys: [], commandId: "c1" }]);
    expect(appRequests).toEqual([]);
  });

  it("reports a value it stored but could not apply", async () => {
    const { handlers, acks } = await harness({ applyFailures: [{ key: "mainAgent.model", message: "Unknown model: nope/x" }] });
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "mainAgent.model", value: "nope/x" });
    expect(acks[0]).toMatchObject({ key: "mainAgent.model", value: "nope/x", persisted: true, applied: false, errorMessage: "Unknown model: nope/x" });
  });

  it("sets the new-Pickle completion defaults, by value or by toggle, for the main agent too", async () => {
    const { handlers, acks, store } = await harness();
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "notifications.newPicklesNotifyMainOnCompletion", value: false, caller: "mainAgent" });
    await handlers.setPickySettings({ ...base, id: "c2", type: "setPickySettings", key: "notifications.newPicklesNotifyMacOSOnCompletion", value: "toggle", toggle: true });

    expect(acks.map((ack) => [ack.key, ack.value, ack.applied])).toEqual([
      ["notifications.newPicklesNotifyMainOnCompletion", false, true],
      ["notifications.newPicklesNotifyMacOSOnCompletion", true, true],
    ]);
    expect(store.snapshot().settings).toMatchObject({ "notifications.newPicklesNotifyMainOnCompletion": false, "notifications.newPicklesNotifyMacOSOnCompletion": true });
  });

  it("takes a default Pickle folder only when it is an existing folder given as an absolute path", async () => {
    const { handlers, acks, store } = await harness();
    const set = (id: string, value: string) => handlers.setPickySettings({ ...base, id, type: "setPickySettings", key: "pickleAgent.defaultCwd", value });

    await expect(set("c1", "relative/folder")).rejects.toMatchObject({ code: "SETTINGS_VALUE_INVALID", message: expect.stringContaining("absolute path") });
    await expect(set("c2", join(dir, "missing"))).rejects.toMatchObject({ code: "SETTINGS_VALUE_INVALID", message: expect.stringContaining("does not exist") });
    expect(store.snapshot().revision).toBe(1);

    await set("c3", dir);
    expect(acks).toEqual([expect.objectContaining({ key: "pickleAgent.defaultCwd", value: dir, persisted: true, applied: true })]);
  });

  it.each([
    [{ key: "mainAgent.fastMode", value: true, caller: "mainAgent" as const }, "SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT"],
    [{ key: "mainAgent.thinkingLevel", value: "extreme" }, "SETTINGS_VALUE_INVALID"],
    [{ key: "pickleAgent.model", value: 42 }, "SETTINGS_VALUE_INVALID"],
    [{ key: "mainAgent.model", value: "x/y", toggle: true }, "SETTINGS_TOGGLE_NOT_SUPPORTED"],
    [{ key: "mainAgent.model", value: "x/y", displayId: "1" }, "SETTINGS_INVALID_DISPLAY_ID"],
  ])("rejects %o with the Mac app's error code %s and stores nothing", async (request, code) => {
    const { handlers, store } = await harness();
    await expect(handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", ...request })).rejects.toMatchObject({ code });
    expect(store.snapshot().revision).toBe(1);
  });

  it("answers core keys from the daemon's defaults before the app hands over its copy, without asking the app", async () => {
    const { handlers, acks, appRequests, defaults } = await harness({ seeded: false });
    await handlers.getPickySettings({ ...base, id: "c1", type: "getPickySettings", key: "mainAgent.thinkingLevel" });
    await handlers.listPickySettings({ ...base, id: "c2", type: "listPickySettings" });

    expect(acks[0]).toEqual({ key: "mainAgent.thinkingLevel", value: defaults["mainAgent.thinkingLevel"] });
    expect((acks[1]?.entries as unknown[]).length).toBe(18);
    expect(appRequests.map((request) => request.action)).toEqual(["list"]);
  });

  it("keeps a core key the CLI set before the app handed over its copy", async () => {
    const { handlers, acks, store } = await harness({ seeded: false });
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "mainAgent.model", value: "anthropic/claude" });
    await store.seed(values);

    await handlers.getPickySettings({ ...base, id: "c2", type: "getPickySettings", key: "mainAgent.model" });
    expect(acks[0]).toMatchObject({ key: "mainAgent.model", value: "anthropic/claude", persisted: true });
    expect(acks[1]).toEqual({ key: "mainAgent.model", value: "anthropic/claude" });
  });
});
