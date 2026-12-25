/** The main agent beside its conversation, on a scripted Host: alarms that ring, its question, and what its Tasks run on. */
import { describe, expect, it } from "vitest";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "./testing/core-page";
import { until } from "./testing/fake-host";
import { FakeNative } from "./testing/fake-native";
import { FakeShell } from "./testing/fake-shell";
import { FakeClock } from "./voice/testing/fake-clock";
import { FakeVoice } from "./voice/testing/fake-voice";
import { runtimeSettings } from "./voice/testing/settings";

const AT = "2026-12-01T00:00:00.000Z";
const ringing = (id: string) => ({ type: "alarmsUpdated", alarms: [{ id, message: `Leave ${id}`, fireAt: AT, state: "ringing", createdAt: AT }] });
const appSettings = (revision: number, changes = {}) => ({ type: "appSettingsSnapshot", revision, file: "saved", settings: runtimeSettings(changes), secrets: {} });

async function desktop(isPresenting = true) {
  const host = await fakeHost();
  const [voice, shell] = [new FakeVoice(), new FakeShell()];
  const page = startCore(host, { shell, ...(isPresenting ? { presenter: { onUnacknowledged: () => {} } } : {}), timing: FAST, voice: { clock: new FakeClock(), environment: {}, makeVoice: () => voice } });
  for (const topic of ["voice", "overlay/main", "alarms"] as const) page.client.subscribe(topic, () => {});
  await listed(page);
  const chimes = () => shell.calls.filter(([name]) => name === "playSound").length;
  return { host, voice, page, chimes };
}

async function speaking() {
  const world = await desktop();
  const { host, page } = world;
  page.core.nativeEvents.attach(new FakeNative());
  await until("the voice is on", () => state(page, "voice").status === "on" && host.commandsOf("registerAppCapabilities").length > 1 && page.client.state("connection")?.status === "connected");
  host.broadcast(appSettings(1, { ttsEnabled: true }));
  await settled(page);
  return world;
}

describe("an alarm that rings", () => {
  // parity: P13-113, P16-175, P16-176
  it("chimes, and says its message once when Picky is idle", async () => {
    const { host, page, voice, chimes } = await speaking();
    host.broadcast(ringing("a"));
    await until("it is said", () => voice.spoken.length === 1);
    host.broadcast(ringing("a"));
    await settled(page);
    expect([voice.spoken, chimes()]).toEqual([["Leave a"], 1]);
    expect(state(page, "overlay/main")?.bubble?.text).toBe("Leave a");
    expect(state(page, "alarms").alarms).toHaveLength(1);
    // Now Picky speaks: the next alarm only chimes.
    host.broadcast(ringing("b"));
    await until("it chimed", () => chimes() === 2);
    expect(voice.spoken).toEqual(["Leave a"]);
    expect(state(page, "overlay/main")?.bubble?.text).toBe("Leave a");
  });

  // parity: P13-113, P16-176
  it("shows its message as text while replies are not read aloud", async () => {
    const { host, page, voice, chimes } = await speaking();
    host.broadcast(appSettings(2, { ttsEnabled: false }));
    host.broadcast(ringing("a"));
    await until("it shows", () => state(page, "overlay/main")?.bubble?.text === "Leave a");
    expect([voice.spoken, chimes()]).toEqual([[], 1]);
  });

  it("is left to the client that shows things to the user", async () => {
    const { host, page, chimes } = await desktop(false);
    host.broadcast(ringing("a"));
    await until("it is listed", () => state(page, "alarms").alarms.length === 1);
    expect(chimes()).toBe(0);
  });

  // parity: P16-182
  it("takes one click at a time, and stays until the Host's next list", async () => {
    const { host, page } = await desktop();
    host.broadcast(ringing("a"));
    await until("it is listed", () => state(page, "alarms").alarms.length === 1);
    let release = (): void => {};
    host.answer = (command, reply) => {
      if (command.type !== "snoozeAlarm") return undefined;
      release = () => reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    const first = page.client.command("alarm.snooze", { alarmId: "a", minutes: 5 });
    await until("the first is on its way", () => host.commandsOf("snoozeAlarm").length === 1);
    expect(await page.client.command("alarm.dismiss", { alarmId: "a" })).toMatchObject({ ok: true });
    expect(host.commandsOf("removeAlarm")).toEqual([]);
    expect(state(page, "alarms").alarms).toHaveLength(1);
    release();
    expect(await first).toMatchObject({ ok: true });
    await run(page, "alarm.dismiss", { alarmId: "a" });
    expect(host.commandsOf("removeAlarm")).toHaveLength(1);
  });
});

describe("a question of the main agent", () => {
  const request = (id: string) => ({ id, sessionId: "main", method: "askUserQuestion", title: "Which?", questions: [{ type: "radio", options: [{ value: "A", label: "A" }] }], createdAt: AT });

  // parity: P13-111
  it("stays when its answer is refused, with the reason, and closes when it is taken", async () => {
    const { host, page } = await desktop();
    host.broadcast({ type: "mainExtensionUiRequested", request: request("q") });
    await until("it is asked", () => state(page, "main").question?.id === "q");
    host.answer = (command, reply) => {
      if (command.type !== "answerMainExtensionUi") return undefined;
      reply({ type: "error", code: "invalid", message: "Pick one.", commandId: command.id });
      return "handled";
    };
    expect(await page.client.command("main.answer", { requestId: "q", value: { value: { q1: "A" } } })).toMatchObject({ ok: false, error: { message: "Pick one." } });
    expect(state(page, "main").question?.id).toBe("q");
    host.answer = undefined;
    await run(page, "main.answer", { requestId: "q", value: { value: { q1: "A" } } });
    expect(state(page, "main").question).toBeNull();
    expect(host.commandsOf("answerMainExtensionUi").at(-1)).toMatchObject({ requestId: "q", value: { value: { q1: "A" } } });
  });

  // parity: P14-189
  it("of the app itself is answered here and never sent", async () => {
    const { host, page } = await desktop();
    const answers: unknown[] = [];
    page.core.mainQuestions.ask(request("own") as never, (value) => answers.push(value));
    await until("it is asked", () => state(page, "main").question?.id === "own");
    await run(page, "main.answer", { requestId: "own", value: { value: { q1: "allow" } } });
    await until("it is gone", () => state(page, "main").question === null);
    expect([answers, host.commandsOf("answerMainExtensionUi")]).toEqual([[{ value: { q1: "allow" } }], []]);
  });
});

// parity: P23-095
it("tells what each Task level runs on, or that the daemon cannot say yet", async () => {
  const { host, page } = await desktop();
  const automatic = { fast: { provider: "p", model: "f", thinking: "low" }, balanced: { provider: "p", model: "b", thinking: "medium" }, powerful: { provider: "p", model: "s", thinking: "high" } };
  let known: object = {};
  host.answer = (command, reply) => {
    if (command.type === "getMainTaskModelPresets") reply({ type: "mainTaskModelPresets", commandId: command.id, ...known });
    return undefined;
  };
  expect(await run(page, "main.taskModels", {})).toEqual({ automatic: null });
  known = { automatic };
  expect(await run(page, "main.taskModels", {})).toEqual({ automatic });
});
