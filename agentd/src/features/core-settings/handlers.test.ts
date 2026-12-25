import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import type { EventPayload } from "../slice-contract.js";
import { CoreSettingsService } from "./core-settings-service.js";
import { CoreSettingsStore } from "./core-settings-store.js";
import { defaultCoreSettings } from "./defaults.js";
import { coreSettingsCommandHandlers } from "./handlers.js";
import { CORE_SETTING_KEYS, type CoreSettingsValues } from "./schema.js";

const values: CoreSettingsValues = {
  "mainAgent.model": "",
  "mainAgent.thinkingLevel": "medium",
  "mainAgent.fastMode": false,
  "pickleAgent.model": "",
  "pickleAgent.thinkingLevel": "automatic",
  "notifications.newPicklesNotifyMainOnCompletion": false,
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

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-core-settings-handlers-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function harness(options: { seeded?: boolean; appOwner?: boolean; primary?: boolean } = {}) {
  const sent: EventPayload[] = [];
  const broadcast: EventPayload[] = [];
  const applied: Array<{ next: CoreSettingsValues; previous: CoreSettingsValues }> = [];
  const defaults = defaultCoreSettings(dir);
  const store = new CoreSettingsStore(join(dir, "settings.json"), defaults);
  const service = new CoreSettingsService(store, {
    apply: async (next, previous) => { applied.push({ next, previous }); return []; },
    broadcast: (event) => { broadcast.push(event); },
  });
  const handlers = coreSettingsCommandHandlers({
    socket,
    ...(options.primary === false ? {} : { service }),
    isAppOwner: () => options.appOwner ?? true,
    send: (_socket, event) => { sent.push(event); },
  });
  return { handlers, store, sent, broadcast, applied, defaults, ready: options.seeded ? store.seed(values) : Promise.resolve(undefined) };
}

describe("core settings commands", () => {
  // parity: P23-196
  it("answers with the defaults before any hand-over, then applies and broadcasts the app's hand-over once", async () => {
    const { handlers, sent, broadcast, applied, defaults } = harness();

    await handlers.getCoreSettings({ ...base, id: "c1", type: "getCoreSettings" });
    await handlers.seedCoreSettings({ ...base, id: "c2", type: "seedCoreSettings", value: values });
    await handlers.seedCoreSettings({ ...base, id: "c3", type: "seedCoreSettings", value: { ...values, "mainAgent.fastMode": true } });

    const handedOver = { type: "coreSettingsSnapshot", revision: 1, settings: values, unsetKeys: [], commandId: "c2" };
    expect(sent).toEqual([
      { type: "coreSettingsSnapshot", revision: 0, settings: defaults, unsetKeys: CORE_SETTING_KEYS },
      { ...handedOver, commandId: "c3" },
    ]);
    expect(broadcast).toEqual([handedOver]);
    // The daemon already runs on the defaults, so the hand-over applies only what differs; a second one applies nothing.
    expect(applied).toEqual([{ next: values, previous: defaults }]);
  });

  // parity: P19-197
  it("applies and broadcasts a real change and answers only the requester when nothing changed", async () => {
    const { handlers, sent, broadcast, applied, ready } = harness({ seeded: true });
    await ready;

    await handlers.updateCoreSettings({ ...base, id: "c1", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });
    await handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });

    const changed = { ...values, "mainAgent.fastMode": true };
    expect(applied).toEqual([{ next: changed, previous: values }]);
    // Both answers name their command, so the sender knows the daemon took its edit.
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: changed, unsetKeys: [], commandId: "c1" }]);
    expect(sent).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: changed, unsetKeys: [], commandId: "c2" }]);
  });

  it("applies two edits of the same key in arrival order, so the daemon ends on the value it stores", async () => {
    const { handlers, store, applied, ready } = harness({ seeded: true });
    await ready;

    await Promise.all([
      handlers.updateCoreSettings({ ...base, id: "c1", type: "updateCoreSettings", value: { "mainAgent.model": "cli/model" } }),
      handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: { "mainAgent.model": "app/model" } }),
    ]);

    expect(store.snapshot().settings["mainAgent.model"]).toBe("app/model");
    expect(applied.map(({ next, previous }) => `${previous["mainAgent.model"]}->${next["mainAgent.model"]}`)).toEqual(["->cli/model", "cli/model->app/model"]);
  });

  it("lets only the Picky app seed or edit, and keeps the settings on the primary daemon", async () => {
    const cli = harness({ appOwner: false });
    await expect(cli.handlers.seedCoreSettings({ ...base, id: "c1", type: "seedCoreSettings", value: values })).rejects.toThrow(/Only the Picky app/);
    await expect(cli.handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: {} })).rejects.toThrow(/Only the Picky app/);
    expect(cli.store.snapshot()).toEqual({ revision: 0, settings: cli.defaults, unsetKeys: CORE_SETTING_KEYS });

    const child = harness({ primary: false });
    await expect(child.handlers.getCoreSettings({ ...base, id: "c3", type: "getCoreSettings" })).rejects.toThrow(/primary Picky daemon/);
  });
});
