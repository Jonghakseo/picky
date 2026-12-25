/**
 * The voice on the Host's own code over real sockets (`@src/gateway/__tests__/remote-turn-stack`): a turn that a paired phone or Telegram
 * started leaves this desktop as it was, and the speech services' keys come from the Host's store. The helper is a fake one.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { writeConnectionInfo } from "@src/connection-info-store";
import { AppSettingsService } from "@src/features/app-settings/app-settings-service";
import { AppSettingsStore } from "@src/features/app-settings/app-settings-store";
import { ThemeImageLibrary } from "@src/features/ui-theme/image-library";
import { readSecretStatuses } from "@src/features/app-settings/secret-status";
import { mainContext, RemoteTurnStack, type MainHandle } from "@src/gateway/__tests__/remote-turn-stack";
import { appSettingsPath } from "@src/host/background-environment";
import type { SecretStore } from "@src/platform/keychain";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { HostClient } from "./host/host-client";
import type { Log } from "./log";
import { run, state } from "./testing/core-page";
import { until } from "./testing/fake-host";
import { FakeNative } from "./testing/fake-native";
import { FakeClock, settle } from "./voice/testing/fake-clock";
import { MAIN_DISPLAY, tone } from "./voice/testing/fake-ports";
import { FakeSpeechServer } from "./voice/testing/fake-speech-server";
import { FakeVoice } from "./voice/testing/fake-voice";

const WAIT = 20_000;
const verifyHost = async () => true;
/** What the system's secret store holds. */
const stored: Record<string, string> = {};
let storeProblem: Error | undefined;
const logged: string[] = [];
const log: Log = (event, fields) => void logged.push(JSON.stringify({ event, fields }));
let stack: RemoteTurnStack;
/** Sends contexts of its own, as another client of the Host. */
let other: HostClient;

const storeOf = (account: string): SecretStore => {
  const attempt = async <T>(act: () => T): Promise<T> => {
    if (storeProblem) throw storeProblem;
    return act();
  };
  return { read: () => attempt(() => stored[account]), write: (secret) => attempt(() => { stored[account] = secret; }), delete: () => attempt(() => { delete stored[account]; }) };
};

let settingsFolder: string;

beforeAll(async () => {
  settingsFolder = await mkdtemp(join(tmpdir(), "picky-voice-host-"));
  await mkdir(dirname(appSettingsPath(settingsFolder)), { recursive: true });
  await writeFile(appSettingsPath(settingsFolder), JSON.stringify({ onboardingProgress: { practiceStarted: false, completion: "skipped" } }));
  const settings = new AppSettingsService({
    store: new AppSettingsStore({ file: appSettingsPath(settingsFolder), context: { appSupportDir: settingsFolder, systemLanguages: () => ["en"] } }),
    themeImages: new ThemeImageLibrary(settingsFolder),
    readSecrets: () => readSecretStatuses(async (account) => stored[account]),
    openSecret: storeOf,
  });
  await settings.ready;
  stack = await RemoteTurnStack.start({ appSettings: settings });
  // Somebody who has set Picky up: until then nothing is heard.
  stack.supervisor.listMainAgentModels = async () => [{ provider: "anthropic", modelId: "claude", displayName: "Claude", pattern: "anthropic/claude" }];
  const url = new URL(stack.hostUrl);
  await writeConnectionInfo(stack.root, {
    protocolVersion: PROTOCOL_VERSION, url: stack.hostUrl, token: stack.token, port: Number(url.port), pid: process.pid, appSupportDir: stack.root, defaultCwd: stack.root,
    startedAt: new Date().toISOString(), hostBuildId: "build-1", hostRunId: "run-1",
  });
  let isConnected = false;
  other = new HostClient({
    supportDir: stack.root, verifyHost, registration: () => ({ profile: "core", capabilities: ["sessionProjectionV2"] }),
    handlers: { onStatus: (status) => { isConnected = status === "connected"; }, onRegistering: () => {}, onFrame: () => {} },
  });
  other.start();
  await until("the other client is connected", () => isConnected, WAIT);
}, 90_000);

afterAll(async () => {
  other?.stop();
  await stack?.stop();
  await rm(settingsFolder, { recursive: true, force: true });
}, 30_000);

let core: ClientCore;
let page: InProcessPage;
let voice: FakeVoice;
let clock: FakeClock;
afterEach(() => core?.stop());

async function start(options: ConstructorParameters<typeof ClientCore>[0]["voice"]): Promise<void> {
  core = new ClientCore({ supportDir: stack.root, verifyHost, log, presenter: { onUnacknowledged: () => {} }, voice: { environment: {}, ...options } });
  page = connectInProcess(core);
  for (const topic of ["connection", "settings", "main", "voice", "overlay/main", "presentation"] as const) page.client.subscribe(topic, () => {});
  core.start();
  await until("the desktop is there", () => page.client.state("connection")?.sessions === "complete" && page.client.state("settings")?.app != null, WAIT);
}

async function attach(native: FakeNative): Promise<void> {
  core.nativeEvents.attach(native);
  await until("the voice is on and the Host knows", () => state(page, "voice").status === "on" && state(page, "connection").status === "connected", WAIT);
}

/** The user holds the talk key, says it, and lets go. */
async function ask(native: FakeNative, words: string): Promise<void> {
  native.keys.talk(true);
  await settle();
  native.capture.hear(tone(0.5));
  await clock.pass(1.5);
  native.keys.talk(false);
  await settle();
  native.recognizer.listener?.final(words);
}

const screenshot = () => ({ id: "shot", label: "main", path: join(stack.root, "shot.jpg"), screenId: "screen1", bounds: MAIN_DISPLAY.frame, screenshotWidthInPixels: 800, screenshotHeightInPixels: 600, isCursorScreen: true });
const packet = (id: string, warnings: string[]) => () => other.send({ type: "routeTask", context: mainContext(id, { warnings, screenshots: [screenshot()] }) });
const messages = () => state(page, "main").messages.items.length;

/** Everything the agent can do to a desktop in a turn, ending with `ending`. */
const all = (ending: "reply" | "silence") => async (main: MainHandle) => {
  await stack.supervisor.requestAnnotationOverlay({ mode: "clear", annotations: [] });
  if (ending === "silence") return main.endTurn();
  main.say("첫 문장이에요. 둘째 문장이에요.");
};
const SENTENCES = "먼저 볼게요. [RECT: x=10 y=20 w=100 h=40] 여기예요. 눌러 보세요.";
const drawing = async (main: MainHandle) => {
  await stack.supervisor.requestPointerOverlay({ x: 50, y: 50, label: "여기" });
  await stack.supervisor.requestAnnotationOverlay({ mode: "append", annotations: [{ id: "a", shape: "rect", x: 1, y: 2, w: 30, h: 40 }] });
  main.say(SENTENCES);
};

describe("a turn that a phone or a messenger started", () => {
  beforeEach(async () => {
    voice = new FakeVoice();
    clock = new FakeClock();
    await start({ clock, makeVoice: () => voice });
  });

  // parity: P14-056, P22-063
  it("neither draws nor speaks here, nor takes away what a turn of this desktop drew", async () => {
    const native = new FakeNative();
    await attach(native);
    await stack.turn(() => ask(native, "저장 버튼 어디야?"), (main) => main.say(SENTENCES));
    await until("its first sentence is read", () => voice.spoken.length === 1 && state(page, "main").busy === false, WAIT);
    voice.end();
    await clock.pass(3);
    await until("the drawing comes with the second one", () => state(page, "overlay/main")?.drawings.length === 1 && voice.spoken.length === 2, WAIT);
    const before = { overlay: state(page, "overlay/main"), spoken: [...voice.spoken] };
    for (const [name, begin, answer] of [
      ["the phone", stack.fromPhone, all("reply")],
      ["the phone, in silence", stack.fromPhone, all("silence")],
      ["Telegram", stack.fromTelegram, all("reply")],
      ["a remote context with a screenshot", packet("remote-screen", ["remote=true"]), drawing],
    ] as const) {
      const known = messages();
      await stack.turn(begin, answer);
      // Its messages are in the conversation, so what else came with them has been read as well.
      await until(`${name} is in the conversation and over`, () => messages() > known && state(page, "main").busy === false, WAIT);
      expect({ overlay: state(page, "overlay/main"), spoken: voice.spoken }, name).toEqual(before);
    }
  }, 120_000);

  it("is not handed to a page that draws in place of the helper", async () => {
    const events = () => state(page, "presentation").events.map(({ event }) => event.type);
    await stack.turn(packet("remote-page", ["remote=true"]), drawing);
    await stack.turn(stack.fromTelegram, all("silence"));
    await stack.turn(packet("own-page", []), all("reply"));
    await until("the desktop's own reply came", () => events().includes("quickReply"), WAIT);
    expect(state(page, "presentation").events.every(({ event }) => !("remoteChannel" in event))).toBe(true);
    expect(events().filter((type) => type === "quickReply")).toHaveLength(1);
    expect(events()).not.toContain("pointerOverlayRequested");
  }, 120_000);
});

describe("a speech service's API key", () => {
  const KEY = "sk-the-users-own-key";
  let service: FakeSpeechServer;
  beforeEach(async () => {
    storeProblem = undefined;
    for (const account of Object.keys(stored)) delete stored[account];
    service = await FakeSpeechServer.start();
    service.script = [{ chunks: ['{"text":""}'] }];
    await start({});
  });
  afterEach(() => service.stop());
  const check = () => run(page, "voice.checkKey", { provider: "openai", model: "gpt-4o-transcribe", baseUrl: service.url });
  const secrets = () => state(page, "settings").app!.secrets;

  // parity: P13-158, P20-016
  it("is stored by a page that never sees it again, and is what the service is asked with", async () => {
    expect(secrets().OPENAI_STT_API_KEY).toBe("notSet");
    expect(await check()).toEqual({ result: "invalidKey" });
    expect(service.requests).toHaveLength(0);
    await run(page, "settings.storeKey", { account: "OPENAI_STT_API_KEY", key: ` ${KEY}\n` });
    expect(secrets()).toMatchObject({ OPENAI_STT_API_KEY: "set", GROQ_STT_API_KEY: "notSet" });
    expect(stored).toEqual({ OPENAI_STT_API_KEY: KEY });
    expect(await check()).toMatchObject({ result: "connected" });
    expect(service.requests[0]).toMatchObject({ path: "/v1/audio/transcriptions", headers: { authorization: `Bearer ${KEY}` } });
    service.script = [{ status: 401, chunks: ["{}"] }];
    expect(await check()).toEqual({ result: "invalidKey" });
    await run(page, "settings.storeKey", { account: "OPENAI_STT_API_KEY", key: "" });
    expect(secrets().OPENAI_STT_API_KEY).toBe("notSet");
    expect(stored).toEqual({});
    expect(page.received.join("")).not.toContain(KEY);
    expect(logged.join("")).not.toContain(KEY);
  });

  it("that the store refuses is told to the page, and leaves nothing half done", async () => {
    storeProblem = new Error(`security: could not add ${KEY}`);
    expect(await page.client.command("settings.storeKey", { account: "GROQ_STT_API_KEY", key: KEY })).toEqual({ ok: false, error: { code: "appSecretUnavailable", message: "The key could not be saved.", uncertain: false } });
    expect(secrets().GROQ_STT_API_KEY).toBe("unavailable");
    // As on the Mac, a key that cannot be read counts as none.
    expect(await check()).toEqual({ result: "invalidKey" });
    expect(page.received.join("") + logged.join("")).not.toContain(KEY);
  });
});
