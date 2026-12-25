/** `PickyCoreSettingsMirrorTests`: what happens to a change of the settings when the Host is away, refuses it, or knows more than this build. */
import { describe, expect, it } from "vitest";
import { FAST, fakeHost, listed, run, settled, startCore, state, status } from "./testing/core-page";
import { until, type FakeHost, type SentCommand } from "./testing/fake-host";
import { runtimeSettings } from "./voice/testing/settings";

const core = (revision: number, values: Record<string, unknown> = {}) => ({ type: "coreSettingsSnapshot", revision, settings: { "mainAgent.model": "a/one", "mainAgent.thinkingLevel": "off", "pickleAgent.model": "a/two", ...values }, unsetKeys: [] });
const app = (revision: number, values = {}) => ({ type: "appSettingsSnapshot", revision, file: "saved", settings: { ...runtimeSettings(), ...values }, secrets: {} });

async function connected(timing = {}) {
  const host = await fakeHost();
  const page = startCore(host, { timing: { ...FAST, ...timing } });
  await listed(page);
  host.broadcast(core(5));
  host.broadcast(app(5));
  await until("the settings are there", () => state(page, "settings").core !== null && state(page, "settings").app !== null);
  return { host, page, values: () => state(page, "settings").values, change: (path: string[], value: unknown) => page.client.command("settings.change", { changes: [{ path, value }] }) };
}
const sent = (host: FakeHost, type: string) => host.commandsOf(type).map(({ value, changes }) => value ?? changes);
/** The Host is gone for as long as `act` takes. */
async function away(host: FakeHost, page: Parameters<typeof status>[0], act: () => Promise<void>): Promise<void> {
  host.refuseWith = 503;
  host.dropClients();
  await until("the Host is away", () => status(page) !== "connected");
  await act();
  delete host.refuseWith;
  await listed(page);
}

describe("while the Host is away", () => {
  // parity: P19-199, P20-088
  it("a change stays on screen, and only the newest of each setting is sent when the Host is back", async () => {
    const { host, page, values, change } = await connected();
    await away(host, page, async () => {
      for (const [path, value] of [[["mainAgent.model"], "b/first"], [["mainAgent.model"], "b/last"], [["cursor", "showPiCursor"], false], [["ttsEnabled"], false], [["ttsEnabled"], true]] as const) expect(await change([...path], value)).toEqual({ ok: true, value: null });
      expect(values()).toMatchObject({ "mainAgent.model": "b/last", "pickleAgent.model": "a/two", cursor: { showPiCursor: false, enableIdleAnimations: true }, ttsEnabled: true });
      expect([sent(host, "updateCoreSettings"), sent(host, "changeAppSettings")]).toEqual([[], []]);
    });
    // What the Host says first is older than the change.
    host.broadcast(core(1));
    host.broadcast(app(1));
    await until("both owners have it", () => sent(host, "updateCoreSettings").length === 1 && sent(host, "changeAppSettings").length === 1);
    expect(sent(host, "updateCoreSettings")).toEqual([{ "mainAgent.model": "b/last" }]);
    expect(sent(host, "changeAppSettings")).toEqual([[{ path: ["cursor", "showPiCursor"], value: false }, { path: ["ttsEnabled"], value: true }]]);
    host.broadcast(core(2, { "mainAgent.model": "b/last" }));
    host.broadcast(core(3, { "mainAgent.model": "c/elsewhere" }));
    await settled(page);
    // Taken once: from here on the Host decides, and nothing is sent again.
    expect(values()["mainAgent.model"]).toBe("c/elsewhere");
    expect(sent(host, "updateCoreSettings")).toHaveLength(1);
  });

  // parity: P19-200
  it("a change that the Host then refuses goes without a word, and the Host's value is back", async () => {
    const { host, page, values, change } = await connected();
    await away(host, page, async () => { await change(["pickleAgent.model"], "x/refused"); });
    host.answer = (command: SentCommand, reply) => {
      if (command.type !== "updateCoreSettings") return undefined;
      reply({ type: "error", code: "bad_message", message: "no", commandId: command.id });
      return "handled";
    };
    host.broadcast(core(1));
    await until("the Host's value", () => values()["pickleAgent.model"] === "a/two");
    host.broadcast(core(2));
    await settled(page);
    expect(sent(host, "updateCoreSettings")).toHaveLength(1);
  });

  it("a change is refused before anybody said what the settings are", async () => {
    const host = await fakeHost();
    host.refuseWith = 503;
    const page = startCore(host);
    expect(await page.client.command("settings.change", { changes: [{ path: ["mainAgent.model"], value: "x/y" }] })).toMatchObject({ ok: false, error: { code: "notConnected" } });
  });
});

// parity: P19-201
it("only the changed settings are sent, and an older list of the Host changes nothing", async () => {
  const { host, page, values, change } = await connected();
  await change(["mainAgent.model"], "b/new");
  await change(["overlayBubbles", "showPickyResponseBubble"], false);
  expect([sent(host, "updateCoreSettings"), sent(host, "changeAppSettings")]).toEqual([[{ "mainAgent.model": "b/new" }], [[{ path: ["overlayBubbles", "showPickyResponseBubble"], value: false }]]]);
  // Another client changed another setting meanwhile.
  host.broadcast(core(7, { "mainAgent.model": "b/new", "pickleAgent.model": "z/other" }));
  host.broadcast(core(6, { "mainAgent.model": "b/new" }));
  host.broadcast(app(7, { appearance: "light" }));
  host.broadcast(app(6, { appearance: "dark" }));
  await settled(page);
  expect(values()).toMatchObject({ "mainAgent.model": "b/new", "pickleAgent.model": "z/other", appearance: "light" });
});

// parity: P19-202, P20-025
it("a value of a newer Host leaves the last known one on screen, and is not written over", async () => {
  const { host, page, values, change } = await connected();
  const presets = { fast: { model: { provider: "a", id: "x" }, thinking: "colossal" }, balanced: { thinking: "high" } };
  host.broadcast(core(6, { "mainAgent.thinkingLevel": "colossal", "mainAgent.displayName": "", "mainAgent.disabledBuiltinTools": ["tool_of_tomorrow"], "mainAgent.taskModelPresets": presets, "future.setting": 1 }));
  await until("it arrived", () => state(page, "settings").core?.revision === 6);
  expect(values()).toMatchObject({ "mainAgent.thinkingLevel": "off", "mainAgent.disabledBuiltinTools": ["tool_of_tomorrow"], "mainAgent.taskModelPresets": { fast: { model: { provider: "a", id: "x" } }, balanced: { thinking: "high" } } });
  expect(values()["mainAgent.taskModelPresets"]).not.toHaveProperty("fast.thinking");
  expect(values()).not.toHaveProperty("mainAgent.displayName", "");
  await change(["mainAgent.model"], "b/new");
  expect(sent(host, "updateCoreSettings")).toEqual([{ "mainAgent.model": "b/new" }]);
});

// parity: P19-203
it("a change made just before a quit still reaches the Host", async () => {
  const { host, page, change } = await connected({ commandTimeoutMs: 5_000 });
  host.answer = (command: SentCommand, reply) => {
    if (command.type !== "changeAppSettings") return undefined;
    setTimeout(() => reply({ type: "ack", commandId: command.id }), 300);
    return "handled";
  };
  const saved = change(["appearance"], "light");
  await page.core.stop();
  expect(await saved).toEqual({ ok: true, value: null });
  expect(sent(host, "changeAppSettings")).toEqual([[{ path: ["appearance"], value: "light" }]]);
});
