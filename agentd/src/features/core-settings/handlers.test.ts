import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import type { EventPayload } from "../slice-contract.js";
import { CoreSettingsService } from "./core-settings-service.js";
import { CoreSettingsStore } from "./core-settings-store.js";
import { coreSettingsCommandHandlers } from "./handlers.js";
import type { CoreSettingsValues } from "./schema.js";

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
  const applied: Array<{ next: CoreSettingsValues; previous?: CoreSettingsValues }> = [];
  const store = new CoreSettingsStore(join(dir, "settings.json"));
  const service = new CoreSettingsService(store, {
    apply: async (next, previous) => { applied.push(previous ? { next, previous } : { next }); return []; },
    broadcast: (event) => { broadcast.push(event); },
  });
  const handlers = coreSettingsCommandHandlers({
    socket,
    ...(options.primary === false ? {} : { service }),
    isAppOwner: () => options.appOwner ?? true,
    send: (_socket, event) => { sent.push(event); },
  });
  return { handlers, store, sent, broadcast, applied, ready: options.seeded ? store.seed(values) : Promise.resolve(false) };
}

describe("core settings commands", () => {
  it("answers an unseeded snapshot, then applies and broadcasts the app's seed once", async () => {
    const { handlers, sent, broadcast, applied } = harness();

    await handlers.getCoreSettings({ ...base, id: "c1", type: "getCoreSettings" });
    await handlers.seedCoreSettings({ ...base, id: "c2", type: "seedCoreSettings", value: values });
    await handlers.seedCoreSettings({ ...base, id: "c3", type: "seedCoreSettings", value: { ...values, "mainAgent.fastMode": true } });

    expect(sent).toEqual([{ type: "coreSettingsSnapshot", revision: 0 }, { type: "coreSettingsSnapshot", revision: 1, settings: values }]);
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 1, settings: values }]);
    // The daemon starts running on the seeded values once; an ignored seed applies nothing.
    expect(applied).toEqual([{ next: values }]);
  });

  it("applies and broadcasts a real change and answers only the requester when nothing changed", async () => {
    const { handlers, sent, broadcast, applied, ready } = harness({ seeded: true });
    await ready;

    await handlers.updateCoreSettings({ ...base, id: "c1", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });
    await handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });

    const changed = { ...values, "mainAgent.fastMode": true };
    expect(applied).toEqual([{ next: changed, previous: values }]);
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: changed }]);
    expect(sent).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: changed }]);
  });

  it("lets only the Picky app seed or edit, and keeps the settings on the primary daemon", async () => {
    const cli = harness({ appOwner: false });
    await expect(cli.handlers.seedCoreSettings({ ...base, id: "c1", type: "seedCoreSettings", value: values })).rejects.toThrow(/Only the Picky app/);
    await expect(cli.handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: {} })).rejects.toThrow(/Only the Picky app/);
    expect(cli.store.snapshot()).toEqual({ revision: 0 });

    const child = harness({ primary: false });
    await expect(child.handlers.getCoreSettings({ ...base, id: "c3", type: "getCoreSettings" })).rejects.toThrow(/primary Picky daemon/);
  });
});
