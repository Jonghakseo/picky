import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import type { EventPayload } from "../slice-contract.js";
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

function harness(options: { store?: CoreSettingsStore; appOwner?: boolean } = {}) {
  const sent: EventPayload[] = [];
  const broadcast: EventPayload[] = [];
  const applied: Array<{ next: CoreSettingsValues; previous?: CoreSettingsValues }> = [];
  const handlers = coreSettingsCommandHandlers({
    socket,
    store: options.store,
    isAppOwner: () => options.appOwner ?? true,
    send: (_socket, event) => { sent.push(event); },
    broadcast: (event) => { broadcast.push(event); },
    applySettings: async (next, previous) => { applied.push(previous ? { next, previous } : { next }); },
  });
  return { handlers, sent, broadcast, applied };
}

describe("core settings commands", () => {
  it("answers an unseeded snapshot, then broadcasts the app's seed to every client", async () => {
    const store = new CoreSettingsStore(join(dir, "settings.json"));
    const { handlers, sent, broadcast, applied } = harness({ store });

    await handlers.getCoreSettings({ ...base, id: "c1", type: "getCoreSettings" });
    await handlers.seedCoreSettings({ ...base, id: "c2", type: "seedCoreSettings", value: values });
    await handlers.seedCoreSettings({ ...base, id: "c3", type: "seedCoreSettings", value: { ...values, "mainAgent.fastMode": true } });

    expect(sent).toEqual([{ type: "coreSettingsSnapshot", revision: 0 }, { type: "coreSettingsSnapshot", revision: 1, settings: values }]);
    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 1, settings: values }]);
    // The daemon starts running on the seeded values once; an ignored seed applies nothing.
    expect(applied).toEqual([{ next: values }]);
  });

  it("broadcasts a real change and answers only the requester when nothing changed", async () => {
    const store = new CoreSettingsStore(join(dir, "settings.json"));
    await store.seed(values);
    const { handlers, sent, broadcast, applied } = harness({ store });

    await handlers.updateCoreSettings({ ...base, id: "c1", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });
    await handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: { "mainAgent.fastMode": true } });

    expect(applied).toEqual([{ next: { ...values, "mainAgent.fastMode": true }, previous: values }]);

    expect(broadcast).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: { ...values, "mainAgent.fastMode": true } }]);
    expect(sent).toEqual([{ type: "coreSettingsSnapshot", revision: 2, settings: { ...values, "mainAgent.fastMode": true } }]);
  });

  it("lets only the Picky app seed or edit, and keeps the settings on the primary daemon", async () => {
    const store = new CoreSettingsStore(join(dir, "settings.json"));
    const cli = harness({ store, appOwner: false });
    await expect(cli.handlers.seedCoreSettings({ ...base, id: "c1", type: "seedCoreSettings", value: values })).rejects.toThrow(/Only the Picky app/);
    await expect(cli.handlers.updateCoreSettings({ ...base, id: "c2", type: "updateCoreSettings", value: {} })).rejects.toThrow(/Only the Picky app/);
    expect(store.snapshot()).toEqual({ revision: 0 });

    const child = harness();
    await expect(child.handlers.getCoreSettings({ ...base, id: "c3", type: "getCoreSettings" })).rejects.toThrow(/primary Picky daemon/);
  });
});
