/** The connection as a user notices it: when it counts as there, what a command does meanwhile, how often it is tried, and what a log may say. */
import { describe, expect, it } from "vitest";
import { parseCommand } from "@src/protocol";
import { isoTimestamp } from "@src/protocol-base";
import { FAST, fakeHost, listed, run, settled, startCore, state, status } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { HostClient } from "./host-client";

describe("a connection that is being made", () => {
  // parity: P20-196, P20-197
  it("counts only after the Host's hello, and keeps a command until then", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.holdsHello = true;
    const page = startCore(host, { timing: { ...FAST, stepTimeoutMs: 5_000 } });
    await until("the socket is open", () => host.connections.length === 1);
    let outcome: unknown;
    const sent = page.client.command("main.new", {}).then((answer) => { outcome = answer; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect([status(page), outcome, host.commands]).toEqual(["connecting", undefined, []]);
    host.greet();
    await sent;
    expect(outcome).toMatchObject({ ok: true });
    expect(host.commands.map(({ type }) => type).slice(0, 2)).toEqual(["registerAppCapabilities", "resetMainAgent"]);
    await listed(page);
  });

  // parity: P20-197
  it("gives a command up when the hello does not come in time, and at once when the connection is lost", async () => {
    const host = await fakeHost();
    host.holdsHello = true;
    const page = startCore(host, { timing: { ...FAST, stepTimeoutMs: 5_000, readyTimeoutMs: 40 } });
    await until("the socket is open", () => host.connections.length === 1);
    expect(await page.client.command("main.new", {})).toMatchObject({ ok: false, error: { code: "notConnected", uncertain: false } });
    const patient = await fakeHost();
    patient.holdsHello = true;
    const other = startCore(patient, { timing: { ...FAST, stepTimeoutMs: 5_000, retryMs: 5_000, startupWindowMs: 0 } });
    await until("the socket is open", () => patient.connections.length === 1);
    const sent = other.client.command("main.new", {});
    patient.dropClients();
    expect(await sent).toMatchObject({ ok: false, error: { code: "notConnected", uncertain: false } });
  });

  // parity: P20-199
  it("is tried again after 1, 2, 4, 8, 16, and then every 30 seconds, from the start again after one that worked", async () => {
    const host = await fakeHost();
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    // Only the retries take these times; they pass at once.
    globalThis.setTimeout = ((act: () => void, ms = 0) => {
      if (ms >= 1_000 && ms <= 30_000 && ms % 1_000 === 0 && ms !== 10_000 && ms !== 5_000) {
        waits.push(ms / 1_000);
        return real(act, 1);
      }
      return real(act, ms);
    }) as typeof setTimeout;
    let isConnected = false;
    const client = new HostClient({
      supportDir: host.supportDir, verifyHost: async () => true, registration: () => ({ profile: "core", capabilities: [] }), timing: { startupWindowMs: 0 },
      handlers: { onStatus: (next) => { isConnected = next === "connected"; }, onRegistering: () => {}, onFrame: () => {} },
    });
    try {
      host.refuseWith = 500;
      client.start();
      await until("it tried eight times", () => waits.length >= 8);
      expect(waits.slice(0, 7)).toEqual([1, 2, 4, 8, 16, 30, 30]);
      host.refuseWith = undefined;
      await until("it is connected", () => isConnected);
      waits.length = 0;
      host.refuseWith = 500;
      host.dropClients();
      // The 30 seconds in between are the socket library's, for the end of the old connection.
      const again = () => waits.filter((wait) => wait < 30);
      await until("it tries again", () => again().length >= 3);
      expect(again().slice(0, 3)).toEqual([1, 2, 4]);
    } finally {
      client.stop();
      globalThis.setTimeout = real;
    }
  });
});

describe("what the Host says and is told", () => {
  // parity: P23-003
  it("may be something newer than this client, which only notes its name", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const logged: string[] = [];
    const page = startCore(host, { log: (event, fields) => void logged.push(JSON.stringify([event, fields])) });
    await listed(page);
    const before = page.received.length;
    for (let time = 0; time < 2; time += 1) host.broadcast({ type: "somethingNewer", sessionId: "a", secret: "SECRET" });
    await settled(page);
    expect(page.received.slice(before).some((message) => message.includes("somethingNewer"))).toBe(false);
    expect(logged.filter((line) => line.includes("somethingNewer"))).toEqual(['["host event not used",{"type":"somethingNewer"}]']);
    expect(status(page)).toBe("connected");
  });

  // parity: P20-218
  it("leaves names and ids in the log, never what was written, a key, or the token", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const logged: string[] = [];
    const page = startCore(host, { log: (event, fields) => void logged.push(JSON.stringify([event, fields])) });
    await listed(page);
    host.answer = (command, reply) => {
      if (!["followUp", "routeTask", "writeAppSecret", "changeAppSettings"].includes(command.type)) return undefined;
      reply({ type: "error", code: "bad_message", message: "refused", commandId: command.id });
      return "handled";
    };
    await page.client.command("session.send", { sessionId: "a", kind: "followUp", text: "SECRET one" });
    await page.client.command("main.send", { text: "SECRET two" });
    await page.client.command("settings.storeKey", { account: "GROQ_STT_API_KEY", key: "SECRET three" });
    host.broadcast({ type: "mainMessageAppended", message: { role: "assistant", text: "SECRET four", createdAt: "2026-12-01T00:00:00.000Z" } });
    host.broadcastText('{"type": "SECRET five');
    host.broadcast({ type: "error", message: "late", code: "x", commandId: "gone" });
    host.dropClients();
    await until("it is back", () => host.commandsOf("registerAppCapabilities").length === 2 && status(page) === "connected");
    expect(logged.length).toBeGreaterThan(2);
    expect(logged.join("\n")).not.toMatch(/SECRET|fake-host-token/);
  });

  // parity: P23-006
  it("keeps truth values, numbers, texts, lists, objects and nothing apart, both ways", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await until("connected", () => status(page) === "connected");
    const value = { yes: true, one: 1, text: "1", half: 0.5, list: [false, 0, "", null, []], none: null, object: {} };
    await run(page, "settings.change", { changes: [{ path: ["future"], value }] });
    expect(host.commandsOf("changeAppSettings")[0]!.changes).toEqual([{ path: ["future"], value }]);
    host.broadcast({ type: "appSettingsSnapshot", revision: 1, file: "saved", settings: { future: value }, secrets: {} });
    await settled(page);
    expect(state(page, "settings").app?.values).toEqual({ future: value });
  });

  // parity: P23-005
  it("has times with and without fractions, writes them with milliseconds, and names the field of a bad one", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await until("connected", () => status(page) === "connected");
    await run(page, "main.send", { text: "hello" });
    const { capturedAt } = host.commandsOf("routeTask")[0]!.context as { capturedAt: string };
    expect(capturedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    for (const time of [capturedAt, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00.5Z"]) expect(isoTimestamp.safeParse(time).success, time).toBe(true);
    const { id, type, context, protocolVersion } = host.commandsOf("routeTask")[0]!;
    const sent = { id, type, context, protocolVersion };
    expect(() => parseCommand(sent)).not.toThrow();
    expect(() => parseCommand({ ...sent, context: { ...context as object, capturedAt: "yesterday" } })).toThrow(/capturedAt/);
  });
});

// parity: P23-195
it("takes an answer of a type it does not know for the answer to its command", async () => {
  const host = await fakeHost();
  let isConnected = false;
  const client = new HostClient({
    supportDir: host.supportDir, verifyHost: async () => true, registration: () => ({ profile: "core", capabilities: [] }), timing: FAST,
    handlers: { onStatus: (next) => { isConnected = next === "connected"; }, onRegistering: () => {}, onFrame: () => {} },
  });
  client.start();
  try {
    await until("connected", () => isConnected);
    host.answer = (command, reply) => {
      if (command.type !== "ask") return undefined;
      reply({ type: "answerOfTomorrow", commandId: command.id, value: 1 });
      return undefined;
    };
    expect(await client.request({ type: "ask" })).toMatchObject({ type: "answerOfTomorrow", value: 1 });
  } finally {
    client.stop();
  }
});

describe("a quit", () => {
  // parity: P21-026
  it("waits for a change of the settings that is on its way, and not for ever", async () => {
    const host = await fakeHost();
    const page = startCore(host, { timing: { ...FAST, commandTimeoutMs: 5_000 } });
    await until("connected", () => status(page) === "connected");
    let answer = (): void => {};
    host.answer = (command, reply) => {
      if (command.type !== "updateCoreSettings") return undefined;
      answer = () => reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    const saved = page.client.command("settings.change", { changes: [{ path: ["mainAgent.displayName"], value: "Momo" }] });
    await until("it is on its way", () => host.commandsOf("updateCoreSettings").length === 1);
    let isStopped = false;
    const stopping = page.core.stop().then(() => { isStopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isStopped).toBe(false);
    answer();
    await stopping;
    expect(await saved).toMatchObject({ ok: true });
  });
});
