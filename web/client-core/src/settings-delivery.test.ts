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
  // An attempt that read the Host's file before `act` wrote it must not be the one that gets through. With a real Host it cannot:
  // another run has another pid, and the old one's file counts as missing. Two refusals later every attempt has read the new file.
  const refused = host.connections.length;
  await until("the attempts that were under way have failed", () => host.connections.length >= refused + 2);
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

  // parity: P19-199
  it("a change whose connection goes before the answer is sent again, and a newer one of the same setting wins", async () => {
    const { host, page, values, change } = await connected({ commandTimeoutMs: 5_000 });
    let isDeaf = true;
    host.answer = (command: SentCommand) => (isDeaf && /^(update|change)\w*Settings$/.test(command.type) ? "handled" : undefined);
    const [first, app1] = [change(["mainAgent.model"], "b/first"), change(["appearance"], "light")];
    await until("both are on their way", () => sent(host, "updateCoreSettings").length === 1 && sent(host, "changeAppSettings").length === 1);
    const second = change(["mainAgent.model"], "b/second");
    await until("so is the newer one", () => sent(host, "updateCoreSettings").length === 2);
    await away(host, page, async () => {
      expect([await first, await app1, await second]).toEqual([{ ok: true, value: null }, { ok: true, value: null }, { ok: true, value: null }]);
      expect(values()).toMatchObject({ "mainAgent.model": "b/second", appearance: "light" });
      isDeaf = false;
    });
    host.broadcast(core(1));
    host.broadcast(app(1));
    await until("both were sent again", () => sent(host, "updateCoreSettings").length === 3 && sent(host, "changeAppSettings").length === 2);
    expect([sent(host, "updateCoreSettings").at(-1), sent(host, "changeAppSettings").at(-1)]).toEqual([{ "mainAgent.model": "b/second" }, [{ path: ["appearance"], value: "light" }]]);
  });

  // parity: P19-199
  it("a change is lost when Picky quits before the Host is back", async () => {
    const { host, page, change } = await connected();
    host.refuseWith = 503;
    host.dropClients();
    await until("the Host is away", () => status(page) !== "connected");
    expect(await change(["mainAgent.model"], "b/lost")).toEqual({ ok: true, value: null });
    await page.core.stop();
    delete host.refuseWith;
    const next = startCore(host);
    await listed(next);
    host.broadcast(core(1));
    await until("the settings are there", () => state(next, "settings").core !== null);
    await settled(next);
    expect([state(next, "settings").values["mainAgent.model"], sent(host, "updateCoreSettings")]).toEqual(["a/one", []]);
  });

  // Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-200
  it("a change that the Host then refuses is told, and the Host's value is back", async () => {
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
    expect(state(page, "settings").refused).toEqual([{ id: 1, code: "bad_message", message: "no", value: "x/refused" }]);
  });

  it("one refused change costs no other that waited with it", async () => {
    const { host, page, values, change } = await connected();
    await away(host, page, async () => {
      await change(["piCodingAgentDir"], "/gone");
      await change(["appearance"], "light");
    });
    host.answer = (command: SentCommand, reply) => {
      if (command.type !== "changeAppSettings" || !JSON.stringify(command.changes).includes("/gone")) return undefined;
      reply({ type: "error", code: "appSettingsInvalidPiFolder", message: "Not a folder: /gone", commandId: command.id });
      return "handled";
    };
    host.broadcast(app(1));
    await until("each was tried", () => sent(host, "changeAppSettings").length === 3);
    host.broadcast(app(2, { appearance: "light" }));
    await until("it is told", () => state(page, "settings").refused !== undefined);
    expect(sent(host, "changeAppSettings").at(-1)).toEqual([{ path: ["appearance"], value: "light" }]);
    expect([state(page, "settings").refused, values().appearance, values().piCodingAgentDir]).toEqual([[{ id: 1, code: "appSettingsInvalidPiFolder", message: "Not a folder: /gone", value: "/gone" }], "light", runtimeSettings().piCodingAgentDir]);
  });

  it("each refused change is told, and one that was changed again while the others were tried does not go out with its older value", async () => {
    const { host, page, values, change } = await connected();
    await away(host, page, async () => {
      await change(["piCodingAgentDir"], "/gone");
      await change(["piBinaryPath"], "/gone/pi");
      await change(["appearance"], "light");
    });
    let answerFirst!: () => void;
    host.answer = (command: SentCommand, reply) => {
      if (command.type !== "changeAppSettings") return undefined;
      const [{ path: [name] }, ...more] = command.changes as [{ path: string[] }];
      if (name === "appearance") return undefined;
      const refuse = () => reply({ type: "error", code: name === "piBinaryPath" ? "appSettingsInvalidPiExecutable" : "appSettingsInvalidPiFolder", message: "no", commandId: command.id });
      // The folder is on a drive that takes its time.
      if (more.length === 0 && name === "piCodingAgentDir") answerFirst = refuse;
      else refuse();
      return "handled";
    };
    host.broadcast(app(1));
    await until("the first is tried by itself", () => answerFirst !== undefined);
    expect(await change(["appearance"], "dark")).toEqual({ ok: true, value: null });
    answerFirst();
    await until("both are told", () => state(page, "settings").refused?.length === 2);
    await settled(page);
    expect(state(page, "settings").refused!.map(({ id, code, value }) => [id, code, value])).toEqual([[1, "appSettingsInvalidPiFolder", "/gone"], [2, "appSettingsInvalidPiExecutable", "/gone/pi"]]);
    expect(sent(host, "changeAppSettings").slice(1).filter((changes) => JSON.stringify(changes).includes("appearance"))).toEqual([[{ path: ["appearance"], value: "dark" }]]);
    host.broadcast(app(2, { appearance: "dark" }));
    await until("the newest holds", () => values().appearance === "dark");
  });

  it("a change is refused before anybody said what the settings are", async () => {
    const host = await fakeHost();
    host.refuseWith = 503;
    const page = startCore(host);
    expect(await page.client.command("settings.change", { changes: [{ path: ["mainAgent.model"], value: "x/y" }] })).toMatchObject({ ok: false, error: { code: "notConnected" } });
  });
});

// parity: P20-088
it("a switch that is turned and turned back at once ends as it was left", async () => {
  const { host, page, values, change } = await connected();
  const answers: Array<() => void> = [];
  let revision = 5;
  host.answer = (command: SentCommand, reply) => {
    if (command.type !== "changeAppSettings") return undefined;
    const [{ value }] = command.changes as [{ value: boolean }];
    answers.push(() => { host.broadcast(app(revision += 1, { ttsEnabled: value })); reply({ type: "ack", commandId: command.id }); });
    return "handled";
  };
  const [off, on] = [change(["ttsEnabled"], false), change(["ttsEnabled"], true)];
  await until("both were sent", () => answers.length === 2);
  expect(sent(host, "changeAppSettings")).toEqual([[{ path: ["ttsEnabled"], value: false }], [{ path: ["ttsEnabled"], value: true }]]);
  for (const answer of answers) answer();
  expect([await off, await on]).toEqual([{ ok: true, value: null }, { ok: true, value: null }]);
  await settled(page);
  expect(values().ttsEnabled).toBe(true);
});

// parity: P11-293
it("a changed Pi folder waits for a restart, until it is changed back or another run of the Host has read it", async () => {
  const { host, page } = await connected();
  const waits = () => state(page, "settings").requiresRestart ?? false;
  const says = async (revision: number, piCodingAgentDir: string): Promise<boolean> => {
    host.broadcast(app(revision, { piCodingAgentDir, piBinaryPath: `/bin/pi-${revision}`, appearance: "light" }));
    await until("the settings arrived", () => state(page, "settings").app?.revision === revision);
    return waits();
  };
  expect(waits()).toBe(false);
  // Pi's program, or the folder it uses anyway, asks for nothing.
  expect([await says(6, ""), await says(7, "~/.pi/agent/"), await says(8, "~/elsewhere"), await says(9, "")]).toEqual([false, false, true, false]);
  expect(await says(10, "~/elsewhere")).toBe(true);
  // The same run after a break has still not read it.
  await away(host, page, async () => {});
  expect(await says(1, "~/elsewhere")).toBe(true);
  await away(host, page, async () => {
    // An attempt that read the old run's file before could still get through.
    await host.unpublish();
    await until("the old run is gone", () => status(page) === "hostMissing");
    await host.publish({ hostRunId: "run-2" });
  });
  expect(await says(2, "~/elsewhere")).toBe(false);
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

// parity: P19-202
it("a value of a newer Host in the first list reads as the default, as the Mac's own copy does", async () => {
  const host = await fakeHost();
  const page = startCore(host);
  await listed(page);
  host.broadcast(core(1, { "mainAgent.thinkingLevel": "colossal", "pickleAgent.thinkingLevel": "colossal", "mainAgent.model": "a/one" }));
  await until("it arrived", () => state(page, "settings").core !== null);
  expect(state(page, "settings").values).toMatchObject({ "mainAgent.thinkingLevel": "off", "pickleAgent.thinkingLevel": "automatic", "mainAgent.model": "a/one" });
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-203
it("a quit does not wait longer than five seconds for a Host that does not answer", async () => {
  const { host, page, change } = await connected({ commandTimeoutMs: 60_000 });
  host.answer = (command: SentCommand) => (command.type === "changeAppSettings" ? "handled" : undefined);
  void change(["appearance"], "light");
  await until("it was sent", () => sent(host, "changeAppSettings").length === 1);
  const from = performance.now();
  await page.core.stop();
  const waited = performance.now() - from;
  expect(waited).toBeGreaterThan(4_900);
  expect(waited).toBeLessThan(15_000);
}, 30_000);

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-203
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
