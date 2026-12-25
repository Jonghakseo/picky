/** The voice as a part of client-core: a helper that comes and goes, its topics and commands, and the settings it follows. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InProcessPage } from "../bridge/in-process";
import type { ClientCore } from "../client-core";
import { silentLog } from "../log";
import { GroqAudioBudget, groqUsageFile } from "../meeting-transcription/groq-budget";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeNative } from "../testing/fake-native";
import { FakeShell } from "../testing/fake-shell";
import { FakeClock, settle } from "./testing/fake-clock";
import { tone } from "./testing/fake-ports";
import { FakeVoice } from "./testing/fake-voice";
import { runtimeSettings } from "./testing/settings";

const capabilities = (host: FakeHost) => host.commandsOf("registerAppCapabilities").at(-1)!.capabilities as string[];
const appSettings = (revision: number, changes = {}) => ({ type: "appSettingsSnapshot", revision, file: "saved", settings: runtimeSettings(changes), secrets: {} });

async function voiceCore() {
  const host = await fakeHost();
  host.add({ id: "a", title: "Research" });
  const [clock, voice, shell] = [new FakeClock(), new FakeVoice(), new FakeShell()];
  const page: InProcessPage & { core: ClientCore } = startCore(host, { shell, presenter: { onUnacknowledged: () => {} }, timing: FAST, systemLanguages: () => ["ko-KR"], voice: { clock, environment: {}, makeVoice: () => voice } });
  for (const topic of ["voice", "overlay/main", "presentation"] as const) page.client.subscribe(topic, () => {});
  await listed(page);
  const attach = async (native = new FakeNative()) => {
    const registrations = host.commandsOf("registerAppCapabilities").length;
    const detach = page.core.nativeEvents.attach(native);
    await until("the Host knows of the helper", () => host.commandsOf("registerAppCapabilities").length > registrations && page.client.state("connection")?.status === "connected");
    return { native, detach };
  };
  return { host, page, clock, voice, shell, attach };
}

async function say(native: FakeNative, clock: FakeClock, text: string): Promise<void> {
  native.keys.talk(true);
  await settle();
  native.capture.hear(tone(0.5));
  await clock.pass(1.5);
  native.keys.talk(false);
  await settle();
  native.recognizer.listener?.final(text);
  await settle();
}

describe("a native helper", () => {
  // parity: P13-046, P22-063, P23-082, P23-085, P20-133
  it("turns the voice on: a spoken request goes out, and its answer shows and sounds once", async () => {
    const { host, page, clock, voice, attach } = await voiceCore();
    expect(state(page, "voice")).toMatchObject({ status: "off", offReason: "noHelper" });
    expect(state(page, "overlay/main")).toBeNull();
    expect(state(page, "presentation").attached).toBe(true);
    const { native } = await attach();
    expect(capabilities(host)).toEqual(expect.arrayContaining(["externalEntry", "pushToTalkControl"]));
    await until("the pages know", () => state(page, "voice").status === "on" && !state(page, "presentation").attached);
    host.broadcast(appSettings(1));
    await settled(page);
    await say(native, clock, "안녕");
    await until("the request arrived", () => host.commandsOf("routeTask").length === 1);
    await until("a press took the floor", () => state(page, "voice").presses === 1);
    const { id: contextId } = host.commandsOf("routeTask")[0]!.context as { id: string };
    host.broadcast({ type: "mainNarrationChunk", contextId, text: "안녕하세요.", originSource: "voice" });
    await until("the answer shows", () => state(page, "overlay/main")?.bubble?.text === "안녕하세요.");
    host.broadcast({ type: "quickReply", contextId, text: "안녕하세요.", didStreamNarration: true, isFinal: true });
    await settled(page);
    expect(voice.spoken).toEqual(["안녕하세요."]);
  });

  it("that goes away in the middle of a sentence leaves the voice off, and another one starts it fresh", async () => {
    const { host, page, clock, attach } = await voiceCore();
    const { native, detach } = await attach();
    native.keys.talk(true);
    await settle();
    await until("it listens", () => state(page, "voice").phase === "recording");
    detach();
    await until("the voice is off", () => state(page, "voice").status === "off");
    expect(state(page, "voice")).toMatchObject({ offReason: "noHelper", phase: "idle" });
    expect(state(page, "overlay/main")).toBeNull();
    native.keys.talk(false);
    native.recognizer.listener?.final("too late");
    await until("the CLI is not sent here", () => !capabilities(host).includes("externalEntry") && page.client.state("connection")?.status === "connected");
    const next = await attach();
    // The end of the old helper says nothing about the new one.
    detach();
    await until("the voice is on again", () => state(page, "voice").status === "on");
    await say(next.native, clock, "다시");
    await until("the request arrived", () => host.commandsOf("routeTask").length === 1);
    expect(host.commandsOf("routeTask")[0]).toMatchObject({ context: { transcript: "다시" } });
  });

  it("without a presenter stays silent and takes nothing from another client", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    page.client.subscribe("voice", () => {});
    await listed(page);
    const native = new FakeNative();
    page.core.nativeEvents.attach(native);
    await until("it says why", () => state(page, "voice").offReason === "noPresenter");
    native.keys.talk(true);
    await settle();
    expect(native.capture.opened).toBe(0);
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(1);
    expect(await page.client.command("voice.stopTurn", {})).toMatchObject({ ok: false, error: { code: "voiceOff", uncertain: false } });
  });
});

describe("a turn from elsewhere", () => {
  // parity: P14-056
  it("of a phone neither shows nor sounds once the Host names its channel (\"remoteTurnLeavesTheDesktopUntouched\")", async () => {
    const { host, page, voice, attach } = await voiceCore();
    await attach();
    await until("the voice is on", () => state(page, "overlay/main") !== null);
    const before = state(page, "overlay/main");
    host.broadcast({ type: "mainNarrationChunk", contextId: "phone-1", text: "전화로 답해요.", originSource: "text", remoteChannel: "phone" });
    host.broadcast({ type: "quickReply", contextId: "phone-1", text: "전화로 답해요.", originSource: "text", replyKind: "main", didStreamNarration: true, remoteChannel: "phone" });
    await settled(page);
    expect(state(page, "overlay/main")).toEqual(before);
    expect(voice.spoken).toEqual([]);
    host.broadcast({ type: "quickReply", contextId: "typed-1", text: "여기서 답해요.", originSource: "text", replyKind: "main" });
    await until("one typed here still shows", () => state(page, "overlay/main")?.bubble?.text === "여기서 답해요.");
  });

  // parity: P21-215, P21-216, P23-149, P23-150, P20-212
  it("of the CLI gets the screen, and its push to talk is the key", async () => {
    const { host, page, attach } = await voiceCore();
    const { native } = await attach();
    host.broadcast({ type: "externalEntryRequested", requestId: "r1", kind: "submitMain", text: "from a terminal" });
    await until("the context went back", () => host.commandsOf("completeExternalEntryRequest").length === 1);
    expect(host.commandsOf("completeExternalEntryRequest")[0]).toMatchObject({ requestId: "r1", context: { source: "cli", transcript: "from a terminal", activeApp: { name: "Notes" }, screenshots: [{ id: "shot-1" }] } });
    await until("the cursor waits for the answer", () => state(page, "overlay/main")?.cursor === "processing");
    native.context.problem = new Error("no screen");
    host.broadcast({ type: "externalEntryRequested", requestId: "r2", kind: "submitMain", text: "x" });
    await until("the failure went back", () => host.commandsOf("completeExternalEntryRequest").length === 2);
    expect(host.commandsOf("completeExternalEntryRequest")[1]).toMatchObject({ requestId: "r2", errorMessage: "no screen" });
    host.broadcast({ type: "pushToTalkControlRequested", requestId: "r3", action: "press" });
    await until("it listens", () => native.capture.isOpen);
    // The answer is still on its way to the Host when the microphone opens here.
    await until("the press was answered", () => host.commandsOf("completePushToTalkControlRequest").length === 1);
    expect(host.commandsOf("completePushToTalkControlRequest")).toMatchObject([{ requestId: "r3" }]);
  });
});

describe("a reply that is read aloud", () => {
  // parity: P12-001, P20-005
  it("counts once for the badges however many sentences it has, and not while reading aloud is off", async () => {
    const { host, page, clock, voice, attach } = await voiceCore();
    await attach();
    const counted = () => host.commandsOf("recordHubActivity").map(({ activity, activityId }) => [activity, activityId]);
    const reply = async (contextId: string) => {
      for (const text of ["첫 문장이에요.", "둘째 문장이에요."]) host.broadcast({ type: "mainNarrationChunk", contextId, text, originSource: "voice" });
      host.broadcast({ type: "quickReply", contextId, text: "첫 문장이에요. 둘째 문장이에요.", originSource: "voice", replyKind: "main", didStreamNarration: true });
      await settled(page);
      for (let sentence = 0; sentence < 2; sentence += 1) {
        voice.end();
        await clock.pass(3);
      }
      await settled(page);
    };
    host.broadcast({ type: "hubActivitySnapshot", revision: 1, seeded: false, activity: {}, earned: {} });
    await reply("one");
    expect(voice.spoken).toHaveLength(2);
    await reply("two");
    expect(counted()).toEqual([["spokenReply", "one"], ["spokenReply", "two"]]);
    host.broadcast(appSettings(1, { ttsEnabled: false }));
    await reply("three");
    expect(counted()).toHaveLength(2);
    host.broadcast({ type: "quickReply", contextId: "four", text: "조용히 보여요.", originSource: "voice", replyKind: "main" });
    await until("it still shows", () => state(page, "overlay/main")?.bubble?.text === "조용히 보여요.");
  });
});

describe("Quick Input", () => {
  // parity: P22-067, P22-143, P23-077, P13-045
  it("sends what was typed with the screens the user chose to the armed Pickle, else to the main agent", async () => {
    const { host, page, clock, attach } = await voiceCore();
    const { native } = await attach();
    host.broadcast(appSettings(1));
    native.context.all = [...native.context.all, { id: "\\\\.\\DISPLAY 2", frame: { x: 800, y: 0, width: 800, height: 600 } }];
    await run(page, "ui.toggleArmed", { sessionId: "a", sticky: false });
    await run(page, "quickInput.opened", {});
    await until("the Pickle gets ready", () => host.commandsOf("warmSession").length === 1);
    await run(page, "voice.chooseDisplay", { display: "\\\\.\\DISPLAY 2", choice: "included" });
    await run(page, "voice.chooseDisplay", { display: "main", choice: "excluded" });
    expect(state(page, "voice").displayOverrides).toEqual({ "\\\\.\\DISPLAY 2": "included", main: "excluded" });
    const sending = page.client.command("quickInput.submit", { text: "look at this" });
    await until("it arrived", () => host.commandsOf("followUp").length === 1);
    await clock.pass(1);
    expect(await sending).toEqual({ ok: true, value: { withScreens: true } });
    expect(host.commandsOf("followUp")[0]).toMatchObject({ sessionId: "a", text: "look at this", visualDslEnabled: true, context: { screenshots: [{ label: "\\\\.\\DISPLAY 2" }] } });
    await until("the choice was for one request", () => Object.keys(state(page, "voice").displayOverrides).length === 0 && state(page, "ui").armedTarget === null);
    void page.client.command("quickInput.submit", { text: "and you?" });
    await until("the main agent has it", () => host.commandsOf("routeTask").length === 1);
    expect(host.commandsOf("routeTask")[0]).toMatchObject({ context: { transcript: "and you?", screenshots: [{ label: "main" }] } });
  });

  it("works without a helper, only without the screen", async () => {
    const { host, page } = await voiceCore();
    host.broadcast(appSettings(1, { armedPickleDispatchMode: "steer" }));
    await settled(page);
    await run(page, "ui.toggleArmed", { sessionId: "a", sticky: false });
    expect(await run(page, "quickInput.submit", { text: "one" })).toEqual({ withScreens: false });
    expect(host.commandsOf("steer")).toMatchObject([{ sessionId: "a", text: "one" }]);
    expect(state(page, "ui").armedTarget).toBeNull();
    await run(page, "ui.toggleArmed", { sessionId: "a", sticky: true });
    expect(await run(page, "quickInput.submit", { text: "two", sessionId: null })).toEqual({ withScreens: false });
    expect(host.commandsOf("routeTask")).toMatchObject([{ context: { transcript: "two", screenshots: [] } }]);
    expect(await page.client.command("quickInput.submit", { text: "three", sessionId: "gone" })).toMatchObject({ ok: false, error: { code: "notFound" } });
  });

  // parity: P22-145
  it("opens with its shortcut where the user is, and the other shortcut opens the next Pickle with news", async () => {
    const { host, page, shell, attach } = await voiceCore();
    const { native } = await attach();
    native.keys.send({ type: "quickInput", at: 0, point: { x: 5, y: 6 } });
    expect(shell.calls).toEqual([["openWindow", { kind: "quickInput", at: { x: 5, y: 6 } }]]);
    host.add({ id: "b", unread: true });
    host.broadcast(host.snapshot("b"));
    await until("the news shows", () => state(page, "dock").rows.b?.unread === true);
    native.keys.send({ type: "focusPickle", at: 0 });
    await until("its card opens", () => state(page, "ui").cardRequest?.sessionId === "b");
    await run(page, "voice.pauseKeys", { paused: true });
    expect(native.keys.isPaused).toBe(true);
  });
});

describe("words for a composer", () => {
  // parity: P13-164, P22-100, P20-135
  it("join its draft, and a failure is told there", async () => {
    const { page, clock, attach } = await voiceCore();
    const { native } = await attach();
    page.client.subscribe("draft/a", () => {});
    await run(page, "draft.set", { draftId: "a", editorRevision: 0, text: "typed" });
    const dictate = async (final: () => void) => {
      await run(page, "voice.dictate", { action: "start", draftId: "a" });
      await settle();
      expect(await page.client.command("voice.dictate", { action: "start", draftId: "main" })).toMatchObject({ ok: false, error: { code: "busy" } });
      await clock.pass(1.5);
      await run(page, "voice.dictate", { action: "stop" });
      await settle();
      final();
      await settle();
    };
    await dictate(() => native.recognizer.listener?.final("spoken"));
    await until("the words arrived", () => state(page, "draft/a").text === "typed\n\nspoken");
    expect(state(page, "voice").composer).toBeNull();
    await dictate(() => native.recognizer.listener?.failed("no engine"));
    await until("the problem shows", () => state(page, "voice").composer?.problem !== undefined);
    expect(state(page, "voice").composer).toMatchObject({ draftId: "a", phase: "idle" });
    await run(page, "voice.dictate", { action: "cancel" });
    expect(state(page, "voice").composer).toBeNull();
    expect(state(page, "draft/a").text).toBe("typed\n\nspoken");
  });
});

describe("speech recognition at Groq", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  // parity: P17-188
  it("counts against the same limits as the meetings' transcripts", async () => {
    const { host, page, clock, attach } = await voiceCore();
    const { native } = await attach();
    host.broadcast(appSettings(1, { sttProvider: "groq" }));
    host.answer = (command, reply) => { if (command.type === "readAppSecret") reply({ type: "appSecretValue", commandId: command.id, account: command.account, value: "gsk_test" }); };
    vi.stubGlobal("fetch", () => Promise.resolve(new Response('{"text":"hello"}')));
    await until("Groq is chosen", () => state(page, "settings").values.sttProvider === "groq");
    await say(native, clock, "not heard here");
    await until("the request went out", () => host.commandsOf("routeTask").length > 0);
    expect(host.commandsOf("routeTask")[0]).toMatchObject({ context: { transcript: "hello" } });
    const now = new Date();
    // Dictation leaves the meetings' own share alone but not the hour's 7,200 s, of which 4,800 are a meeting's.
    const budget = new GroqAudioBudget(groqUsageFile(host.supportDir), silentLog, now);
    budget.record(2_400, "dictation", now);
    expect(budget.meetingRoom(now)).toBeLessThanOrEqual(4_790);
  });
});

describe("a new connection", () => {
  // parity: P13-002
  it("reads the conversation and the settings again, and tells the daemon whether replies are spoken", async () => {
    const { host, page, attach } = await voiceCore();
    await attach();
    host.broadcast(appSettings(1, { ttsEnabled: false, notifications: { notifyOnFailed: false, notifyOnWaitingForInput: false } }));
    await until("the daemon knows", () => host.commandsOf("setMainAgentTTSEnabled").at(-1)?.enabled === false);
    const counts = () => ["listMainMessages", "getCoreSettings", "setMainAgentTTSEnabled"].map((type) => host.commandsOf(type).length);
    const before = counts();
    const connections = host.connections.length;
    host.dropClients();
    // Not "the page shows that it is away": it is back within some 20 ms, and a page that hears of both at once never shows it.
    await until("the Host is asked for a connection again", () => host.connections.length > connections);
    await listed(page);
    await until("everything was asked for again", () => counts().every((count, index) => count > before[index]!));
    expect(host.commandsOf("setMainAgentTTSEnabled").at(-1)).toMatchObject({ enabled: false });
  });
});

describe("settings", () => {
  // parity: P22-133, P22-138, P21-220, P19-233
  it("are one record of what the Host and the daemon keep, and each change goes to its owner", async () => {
    const { host, page } = await voiceCore();
    host.broadcast({ ...appSettings(3, { ttsProvider: "edge" }), secrets: { GROQ_STT_API_KEY: "set" } });
    host.broadcast({ type: "coreSettingsSnapshot", revision: 2, settings: { "mainAgent.model": "p/m" }, unsetKeys: [] });
    await until("both are there", () => state(page, "settings").values["mainAgent.model"] === "p/m" && state(page, "settings").values.ttsProvider === "edge");
    expect(state(page, "settings").app).toMatchObject({ revision: 3, file: "saved", secrets: { GROQ_STT_API_KEY: "set" } });
    await run(page, "settings.change", { changes: [{ path: ["cursor", "showPiCursor"], value: false }, { path: ["mainAgent.model"], value: "x/y" }, { path: ["uiTheme"], remove: true }] });
    expect(host.commandsOf("updateCoreSettings")).toMatchObject([{ value: { "mainAgent.model": "x/y" } }]);
    expect(host.commandsOf("changeAppSettings")).toMatchObject([{ changes: [{ path: ["cursor", "showPiCursor"], value: false }, { path: ["uiTheme"], remove: true }] }]);
    host.answer = (command, reply) => {
      if (command.type !== "changeAppSettings") return undefined;
      reply({ type: "error", code: "appSettingsInvalidValue", message: "no", commandId: command.id });
      return "handled";
    };
    expect(await page.client.command("settings.change", { changes: [{ path: ["ttsProvider"], value: "nonsense" }] })).toMatchObject({ ok: false, error: { code: "appSettingsInvalidValue", uncertain: false } });
    expect(await page.client.command("settings.change", { changes: [{ path: ["mainAgent.model"], remove: true }] })).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  // parity: P22-194, P23-235
  it("that change the voice or the language apply at once", async () => {
    const { host, page, attach } = await voiceCore();
    await attach();
    const languages = () => host.commandsOf("githubTrackSessions").map(({ language }) => language);
    expect(languages().at(-1)).toBe("ko");
    host.broadcast(appSettings(1, { ttsEnabled: true }));
    host.broadcast(appSettings(2, { ttsEnabled: false }));
    await until("the daemon is told that nothing is read aloud", () => host.commandsOf("setMainAgentTTSEnabled").at(-1)?.enabled === false);
    host.broadcast(appSettings(3, { ttsEnabled: false, appLanguage: "en" }));
    await until("the Host writes in the new language", () => languages().at(-1) === "en");
    await settled(page);
  });
});
