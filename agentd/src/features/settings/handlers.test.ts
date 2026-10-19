import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CoreSettingsService, type CoreSettingsApplyFailure } from "../core-settings/core-settings-service.js";
import { CoreSettingsStore } from "../core-settings/core-settings-store.js";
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

async function harness(options: { seeded?: boolean; appConnected?: boolean; applyFailures?: CoreSettingsApplyFailure[]; coreSeedWaitMs?: number } = {}) {
  const appRequests: AppPickySettingsRequest[] = [];
  const acks: Array<Record<string, unknown>> = [];
  const broadcast: EventPayload[] = [];
  const store = new CoreSettingsStore(join(dir, "settings.json"));
  if (options.seeded ?? true) await store.seed(values);
  const coreSettings = new CoreSettingsService(store, {
    apply: async () => options.applyFailures ?? [],
    broadcast: (event) => { broadcast.push(event); },
  });
  const handlers = settingsCommandHandlers({
    socket,
    coreSettings,
    ...(options.coreSeedWaitMs !== undefined ? { coreSeedWaitMs: options.coreSeedWaitMs } : {}),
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
  return { handlers, appRequests, acks, broadcast, store, coreSettings };
}

describe("picky settings commands with daemon-owned core settings", () => {
  it("lists the app's keys and the daemon's core keys in the original order", async () => {
    const { handlers, acks } = await harness();
    await handlers.listPickySettings({ ...base, id: "c1", type: "listPickySettings" });

    const entries = acks[0]?.entries as Array<{ key: string; currentValue: unknown; writable?: boolean }>;
    expect(entries.map((entry) => entry.key)).toEqual([
      "hud.dockVisible", "hud.dockSizePreset",
      "mainAgent.model", "mainAgent.thinkingLevel", "mainAgent.fastMode", "pickleAgent.model", "pickleAgent.thinkingLevel",
      "notifications.newPicklesNotifyMainOnCompletion", "notifications.newPicklesNotifyMacOSOnCompletion",
      "cursor.visible",
    ]);
    expect(entries.find((entry) => entry.key === "mainAgent.model")).toMatchObject({ currentValue: "openai-codex/gpt-5.5", writable: true });
  });

  it("still lists the core keys when the Picky app is not connected", async () => {
    const { handlers, acks } = await harness({ appConnected: false });
    await handlers.listPickySettings({ ...base, id: "c1", type: "listPickySettings" });
    expect((acks[0]?.entries as unknown[]).length).toBe(7);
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

  it("stores, applies, and broadcasts a core key set, reporting the result the CLI prints", async () => {
    const { handlers, acks, broadcast, appRequests } = await harness();
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "mainAgent.fastMode", value: true, toggle: true });

    expect(acks).toEqual([{ key: "mainAgent.fastMode", value: true, persisted: true, applied: true, restartRequired: false, revision: 2 }]);
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: { ...values, "mainAgent.fastMode": true } }]);
    expect(appRequests).toEqual([]);
  });

  it("reports a value it stored but could not apply", async () => {
    const { handlers, acks } = await harness({ applyFailures: [{ key: "mainAgent.model", message: "Unknown model: nope/x" }] });
    await handlers.setPickySettings({ ...base, id: "c1", type: "setPickySettings", key: "mainAgent.model", value: "nope/x" });
    expect(acks[0]).toMatchObject({ key: "mainAgent.model", value: "nope/x", persisted: true, applied: false, errorMessage: "Unknown model: nope/x" });
  });

  it.each([
    [{ key: "notifications.newPicklesNotifyMainOnCompletion", value: false }, "SETTINGS_KEY_NOT_WRITABLE"],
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

  it("answers a core key request made before the app's first hand-over from the daemon, without asking the app", async () => {
    const { handlers, acks, appRequests, coreSettings } = await harness({ seeded: false, coreSeedWaitMs: 1000 });
    const get = handlers.getPickySettings({ ...base, id: "c1", type: "getPickySettings", key: "mainAgent.model" });
    const set = handlers.setPickySettings({ ...base, id: "c2", type: "setPickySettings", key: "mainAgent.fastMode", value: true });
    await coreSettings.seed(values);
    await Promise.all([get, set]);

    expect(acks[0]).toEqual({ key: "mainAgent.model", value: "openai-codex/gpt-5.5" });
    expect(acks[1]).toMatchObject({ key: "mainAgent.fastMode", value: true, persisted: true });
    expect(appRequests).toEqual([]);
  });

  it("reports the app as not connected when no hand-over arrives, without asking the app for the core key", async () => {
    const { handlers, appRequests } = await harness({ seeded: false, coreSeedWaitMs: 20 });
    await expect(handlers.getPickySettings({ ...base, id: "c1", type: "getPickySettings", key: "mainAgent.model" }))
      .rejects.toMatchObject({ code: "APP_SETTINGS_CONTROL_UNAVAILABLE" });
    await expect(handlers.setPickySettings({ ...base, id: "c2", type: "setPickySettings", key: "mainAgent.model", value: "x/y" }))
      .rejects.toMatchObject({ code: "APP_SETTINGS_CONTROL_UNAVAILABLE" });
    expect(appRequests).toEqual([]);
  });

  it("lists the app's keys alone when no hand-over arrives, and the merged list once it has", async () => {
    const early = await harness({ seeded: false, coreSeedWaitMs: 20 });
    await early.handlers.listPickySettings({ ...base, id: "c1", type: "listPickySettings" });
    expect((early.acks[0]?.entries as unknown[]).length).toBe(3);

    const waiting = await harness({ seeded: false, coreSeedWaitMs: 1000 });
    const list = waiting.handlers.listPickySettings({ ...base, id: "c2", type: "listPickySettings" });
    await waiting.coreSettings.seed(values);
    await list;
    expect((waiting.acks[0]?.entries as unknown[]).length).toBe(10);
  });
});
