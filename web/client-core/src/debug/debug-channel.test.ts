/** `picky-debug` against client-core on a scripted Host, with a fake helper and a fake voice (`PickyDebugControlHandlerTests`). */
import { describe, expect, it } from "vitest";
import type { DebugTraceRecord } from "@src/features/debug/schema";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeNative } from "../testing/fake-native";
import { FakeShell } from "../testing/fake-shell";
import { FakeClock, settle } from "../voice/testing/fake-clock";
import { tone } from "../voice/testing/fake-ports";
import { FakeVoice } from "../voice/testing/fake-voice";
import { runtimeSettings } from "../voice/testing/settings";

interface Answer { result?: Record<string, never>; errorCode?: string; errorMessage?: string }

async function debugged(withVoice = true) {
  const host = await fakeHost();
  host.add({ id: "a", title: "Research on SECRET", cwd: "/secret/place" });
  const [clock, voice] = [new FakeClock(), new FakeVoice()];
  const page = startCore(host, { shell: new FakeShell(), presenter: { onUnacknowledged: () => {} }, timing: FAST, voice: { clock, environment: {}, makeVoice: () => voice } });
  for (const topic of ["voice", "overlay/main"] as const) page.client.subscribe(topic, () => {});
  await listed(page);
  const native = new FakeNative();
  if (withVoice) {
    page.core.nativeEvents.attach(native);
    await until("the Host knows of the helper", () => (host.commandsOf("registerAppCapabilities").at(-1)!.capabilities as string[]).includes("pushToTalkControl"));
    await listed(page);
    host.broadcast({ type: "appSettingsSnapshot", revision: 1, file: "saved", settings: runtimeSettings({}), secrets: {} });
    await settled(page);
  }
  let count = 0;
  const ask = async (action: string, text?: string): Promise<Answer> => {
    const requestId = `r${count += 1}`;
    host.broadcast({ type: "debugAppRequested", requestId, commandId: `cmd-${count}`, action, ...(text === undefined ? {} : { text }) });
    const find = () => host.commandsOf("completeDebugApp").find((answer) => answer.requestId === requestId);
    await until(`${action} was answered`, () => find() !== undefined);
    return find() as Answer;
  };
  return { host, page, clock, voice, native, ask };
}

const traced = (host: FakeHost) => host.commandsOf("publishDebugTrace").flatMap(({ records }) => records as DebugTraceRecord[]);
const find = (host: FakeHost, name: string) => traced(host).find((record) => record.name === name);

describe("a snapshot", () => {
  // parity: P23-160, P26-178, P26-179
  it("says where the turn is with ids and counts only, changes nothing, and names this run of the app", async () => {
    const { host, page, ask, clock } = await debugged();
    await run(page, "ui.toggleArmed", { sessionId: "a", sticky: true });
    await run(page, "main.send", { text: "SECRET words" });
    const before = JSON.stringify([state(page, "ui"), state(page, "voice"), state(page, "main")]);
    const { result } = await ask("snapshot");
    expect(result).toMatchObject({
      schemaVersion: 1, interaction: { inputPhase: "idle", outputPhase: "idle", pendingTextInputCount: 0 }, voice: { state: "idle", phase: "idle", pushToTalkHeld: false, dictationInProgress: false },
      submission: { sendingDirectMessage: false }, availability: { daemonChannelAvailable: true }, trace: { pendingCapacity: 500, droppedCount: expect.any(Number) }, identifiers: { armedSessionId: "a", activeInputId: null },
    });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|secret/);
    expect(JSON.stringify([state(page, "ui"), state(page, "voice"), state(page, "main")])).toBe(before);
    await clock.pass(1);
    expect((await ask("snapshot")).result!.instanceId).toBe(result!.instanceId);
    const another = await debugged(false);
    const { result: other } = await another.ask("snapshot");
    expect(other!.instanceId).not.toBe(result!.instanceId);
    expect(other).toMatchObject({ interaction: { inputPhase: "unavailable", outputPhase: "unavailable", overlayPhase: "unavailable" }, voice: { state: "unavailable", phase: "unavailable" }, availability: { microphoneGranted: false } });
  });
});

describe("a typed request", () => {
  // parity: P26-180, P26-184, P23-161
  it("goes the way of the user's own, answers with its input id, and leaves a trace without its words", async () => {
    const { host, ask } = await debugged();
    const { result } = await ask("text", "  tell me the SECRET \n");
    expect(result).toEqual({ schemaVersion: 1, action: "text", accepted: true, inputId: expect.any(String), commandId: "cmd-1", textLength: 18, completesTurn: false });
    expect(host.commandsOf("routeTask")).toMatchObject([{ context: { transcript: "tell me the SECRET", source: "text" } }]);
    const contextId = (host.commandsOf("routeTask")[0]!.context as { id: string }).id;
    host.broadcast({ type: "quickReply", contextId, text: "The SECRET is out.", originSource: "text", replyKind: "main" });
    await until("the trace arrived", () => find(host, "interaction.quickReply") !== undefined);
    const own = traced(host).filter(({ commandId }) => commandId === "cmd-1");
    expect(own.map(({ name }) => name)).toEqual(expect.arrayContaining(["debug.textInjected", "interaction.textSubmitted", "interaction.textContextCaptured", "agent.submit.sent", "debug.textSettled", "interaction.quickReply"]));
    expect(own.find(({ name }) => name === "interaction.textSubmitted")).toMatchObject({ inputId: result!.inputId, textLength: 18 });
    expect(JSON.stringify(traced(host))).not.toContain("SECRET");
  });

  // parity: P26-181, P26-187
  it("is refused when it is blank, too long, or would run into the user's own input", async () => {
    const { host, native, ask } = await debugged();
    expect(await ask("text", " \n")).toMatchObject({ errorCode: "debug.text.required", errorMessage: "Debug text injection needs non-blank text." });
    expect(await ask("text", "x".repeat(32_001))).toMatchObject({ errorCode: "debug.text.tooLong", errorMessage: "Debug text must be 32000 characters or fewer." });
    native.keys.talk(true);
    await settle();
    expect(await ask("text", "hello")).toMatchObject({ errorCode: "debug.busy", errorMessage: "Picky cannot take this debug action right now: push-to-talk is held." });
    expect(host.commandsOf("routeTask")).toEqual([]);
    expect(await ask("somethingNew")).toMatchObject({ errorCode: "debug.action.unknown" });
  });

  // parity: P26-180
  it("is still sent without the voice, and says when it did not leave", async () => {
    const { host, ask } = await debugged(false);
    expect((await ask("text", "hello")).result).toMatchObject({ accepted: true });
    expect(host.commandsOf("routeTask")).toHaveLength(1);
    host.answer = (command, reply) => {
      if (command.type !== "routeTask") return undefined;
      reply({ type: "error", code: "bad_message", message: "no", commandId: command.id });
      return "handled";
    };
    expect((await ask("text", "again")).result).toMatchObject({ accepted: false });
    expect(await ask("pttPress")).toMatchObject({ errorCode: "debug.unavailable" });
  });
});

describe("the talk key", () => {
  // parity: P26-182, P26-186, P23-160
  it("is the real one: it opens the microphone, its second press or release is an error, and the turn is timed to the first sound", async () => {
    const { host, native, clock, voice, ask } = await debugged();
    expect(await ask("pttRelease")).toMatchObject({ errorCode: "debug.ptt.notHeld" });
    const { result: press } = await ask("pttPress");
    expect(press).toMatchObject({ action: "pttPress", applied: true, pushToTalkHeld: true, inputStarted: true, inputId: expect.any(String), completesTurn: false });
    await until("it listens", () => native.capture.isOpen);
    expect(await ask("pttPress")).toMatchObject({ errorCode: "debug.ptt.alreadyHeld" });
    native.capture.hear(tone(0.5));
    await clock.pass(1.5);
    const { result: release } = await ask("pttRelease");
    expect(release).toMatchObject({ applied: true, pushToTalkHeld: false, inputId: press!.inputId });
    expect(release).not.toHaveProperty("inputStarted");
    native.recognizer.listener?.final("hello");
    await until("the request left", () => host.commandsOf("routeTask").length === 1);
    await until("it is traced to the press", () => find(host, "agent.submit.sent") !== undefined);
    expect(find(host, "interaction.transcriptFinal")).toMatchObject({ inputId: press!.inputId, commandId: "cmd-2", modality: "audio" });
    expect(find(host, "agent.submit.sent")!.commandId).toBe("cmd-2");
    const contextId = (host.commandsOf("routeTask")[0]!.context as { id: string }).id;
    host.broadcast({ type: "mainNarrationChunk", contextId, text: "The SECRET is out.", originSource: "voice" });
    await until("it is read", () => voice.spoken.length === 1);
    voice.sound("edge");
    await until("the sound is traced", () => find(host, "speech.audioStarted") !== undefined);
    const { target } = find(host, "interaction.speechStarted")!;
    expect([find(host, "speech.synthesisFinished"), find(host, "speech.audioStarted")]).toMatchObject([{ contextId, outcome: "edge", target }, { contextId, outcome: "edge", target }]);
    expect(JSON.stringify(traced(host))).not.toContain("SECRET");
  });
});
