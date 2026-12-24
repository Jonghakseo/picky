import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSettingsService } from "../features/app-settings/app-settings-service.js";
import { AppSettingsStore } from "../features/app-settings/app-settings-store.js";
import { readSecretStatuses } from "../features/app-settings/secret-status.js";
import { FakeClient, FakeNetwork, FakeTopology, registrationCommand, type FakeDaemon } from "./__tests__/session-testkit.js";
import { AppSettingsSnapshotEventSchema } from "./app-settings-protocol.js";
import { createHostAppSettings, HOST_APP_SETTINGS_ENV } from "./app-settings-wiring.js";
import { appSettingsPath } from "./background-environment.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";
type Json = Record<string, unknown>;

let root: string;
let network: FakeNetwork;
let primary: FakeDaemon;
let topology: FakeTopology;
let storedKeys: Record<string, string>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-app-settings-"));
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  storedKeys = { GROQ_STT_API_KEY: "gsk-secret" };
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const store = () => new AppSettingsStore({ file: appSettingsPath(root), context: { appSupportDir: root, systemLanguages: () => ["en"] } });

async function startEndpoint(served = true): Promise<SessionEndpoint> {
  const appSettings = new AppSettingsService({
    store: store(),
    readSecrets: () => readSecretStatuses(async (account) => {
      if (account === "TELEGRAM_BOT_TOKEN") throw new Error("no store");
      return storedKeys[account];
    }),
    coreEntries: async () => [{ key: "mainAgent.model", currentValue: "x/y" }],
  });
  await appSettings.ready;
  return new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), ...(served ? { appSettings } : {}), timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}

function connect(endpoint: SessionEndpoint): { client: FakeClient; send: (frame: object) => void; ask: (frame: Json) => Promise<Json> } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (frame: object): void => connection.receive(JSON.stringify(frame));
  let count = 0;
  return {
    client,
    send,
    // Resolves with the frame that ends the command: its error, its CLI answer, or the ack behind its snapshot.
    ask: async (frame) => {
      const id = `ask-${(count += 1)}`;
      send({ id, protocolVersion: PROTOCOL, ...frame });
      const ends = (candidate: Json): boolean => candidate.commandId === id && ["ack", "error", "pickySettingsAck"].includes(String(candidate.type));
      await vi.waitFor(() => expect(client.frames.some(ends)).toBe(true));
      return client.frames.find(ends)!;
    },
  };
}

const register = (id: string) => ({ id, protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings"], profile: "desktop" });
const snapshots = (client: FakeClient): Json[] => client.framesOfType("appSettingsSnapshot");
const changeOf = (...changes: Json[]) => ({ type: "changeAppSettings", changes });
const saved = async (): Promise<Json> => JSON.parse(await readFile(appSettingsPath(root), "utf8")) as Json;

describe("a client that registers appSettings", () => {
  // parity: P20-085, P20-097
  it("is sent the settings and which API keys are set, then every saved change, its own with the command's id", async () => {
    const endpoint = await startEndpoint();
    const actor = connect(endpoint);
    const watcher = connect(endpoint);
    actor.send(register("A"));
    watcher.send(register("W"));
    await network.quiesce();
    const first = snapshots(actor.client)[0]!;
    expect(AppSettingsSnapshotEventSchema.parse(first)).toMatchObject({ revision: 0, file: "fresh", secrets: { GROQ_STT_API_KEY: "set", OPENAI_TTS_API_KEY: "notSet", TELEGRAM_BOT_TOKEN: "unavailable" } });
    expect(JSON.stringify(first)).not.toContain("gsk-secret");

    const answer = await actor.ask(changeOf({ path: ["cursor", "showPiCursor"], value: false }));

    expect(answer.type).toBe("ack");
    expect(snapshots(actor.client).at(-1)).toMatchObject({ commandId: answer.commandId, revision: 1, file: "saved", settings: { cursor: { showPiCursor: false } } });
    expect(snapshots(watcher.client).at(-1)).toMatchObject({ revision: 1, settings: { cursor: { showPiCursor: false } } });
    expect(snapshots(watcher.client).at(-1)).not.toHaveProperty("commandId");
    expect(await saved()).toMatchObject({ cursor: { showPiCursor: false } });
    // The daemons never see the capability or the command.
    expect(primary.current.frames.length).toBeGreaterThan(0);
    for (const frame of primary.current.frames) expect(frame).toMatchObject({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] });
  });

  it("is answered with its id also when nothing changed, and nobody else is told", async () => {
    const endpoint = await startEndpoint();
    const actor = connect(endpoint);
    const watcher = connect(endpoint);
    actor.send(register("A"));
    watcher.send(register("W"));
    await network.quiesce();
    const answer = await actor.ask(changeOf({ path: ["ttsEnabled"], value: true }));
    expect(snapshots(actor.client).at(-1)).toMatchObject({ commandId: answer.commandId, revision: 0 });
    expect(snapshots(watcher.client)).toHaveLength(1);
  });

  it("sees a key that was stored since when it asks again", async () => {
    const { client, send, ask } = connect(await startEndpoint());
    send(register("A"));
    await network.quiesce();
    storedKeys.OPENAI_STT_API_KEY = "sk";
    const answer = await ask({ type: "getAppSettings" });
    expect(snapshots(client).at(-1)).toMatchObject({ commandId: answer.commandId, secrets: { OPENAI_STT_API_KEY: "set" } });
  });

  it("is told why a change was refused, and a damaged file is left as it is", async () => {
    await mkdir(path.dirname(appSettingsPath(root)), { recursive: true });
    await writeFile(appSettingsPath(root), "{ broken");
    const { client, send, ask } = connect(await startEndpoint());
    send(register("A"));
    await network.quiesce();
    expect(snapshots(client)[0]).toMatchObject({ file: "unreadable" });
    expect(await ask(changeOf({ path: ["ttsEnabled"], value: false }))).toMatchObject({ type: "error", code: "appSettingsUnreadable" });
    expect(await readFile(appSettingsPath(root), "utf8")).toBe("{ broken");

    await writeFile(appSettingsPath(root), "{}");
    expect(await ask(changeOf({ path: ["mainAgentCwd"], value: path.join(root, "gone") }))).toMatchObject({ type: "error", code: "appSettingsInvalidMainFolder" });
    expect(await ask(changeOf({ path: ["mainAgentModelPattern"], value: "x/y" }))).toMatchObject({ type: "error", code: "appSettingsUnknownKey" });
  });
});

describe("a Host that does not own the settings", () => {
  it("refuses the settings commands and passes `picky settings` on to the primary, which asks the Mac app", async () => {
    const { client, send, ask } = connect(await startEndpoint(false));
    send(register("A"));
    await network.quiesce();
    expect(snapshots(client)).toEqual([]);
    expect(await ask({ type: "getAppSettings" })).toMatchObject({ type: "error", code: "appSettingsNotRegistered" });
    for (const frame of [{ type: "listPickySettings" }, { type: "getPickySettings", key: "cursor.visible" }, { type: "setPickySettings", key: "cursor.visible", value: true }]) send({ id: `cli-${frame.type}`, protocolVersion: PROTOCOL, ...frame });
    await network.quiesce();
    expect(primary.current.frames.map((frame) => frame.type)).toEqual(["registerAppCapabilities", "listPickySettings", "getPickySettings", "setPickySettings"]);
  });

  it("is every Host whose launcher did not ask for the service, and one in the Mac app's own folder", () => {
    const log = vi.fn();
    const create = (env: NodeJS.ProcessEnv, macAppOwns: boolean) => createHostAppSettings({ env, appSupportDir: root, readCoreSettings: async () => undefined, log, macAppOwns: () => macAppOwns });
    expect(create({}, false)).toBeUndefined();
    expect(create({ [HOST_APP_SETTINGS_ENV]: "app" }, false)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(create({ [HOST_APP_SETTINGS_ENV]: "host" }, true)).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Mac app owns"));
  });
});

describe("picky settings on a Host that owns the settings", () => {
  // parity: P20-099, P20-100
  it("lists the app's keys with the primary's core keys, in the order the Mac prints them", async () => {
    const cli = connect(await startEndpoint());
    const answer = await cli.ask({ type: "listPickySettings" });
    const entries = (answer.result as { entries: Json[] }).entries;
    expect(entries.map((entry) => entry.key)).toEqual([
      "hud.dockVisible", "hud.dockSizePreset", "mainAgent.model", "cursor.visible", "appearance", "ui.theme", "voice.ttsEnabled", "voice.ttsSkipWhileMuted",
      "notifications.notifyOnFailed", "notifications.notifyOnWaitingForInput", "language", "screenContext.scope", "screenContext.screenshotQuality",
      "screenContext.attachScreenshotsOnlyWhenInked", "text.size",
    ]);
    expect(entries.find((entry) => entry.key === "text.size")).toMatchObject({ type: "enum", choices: ["90", "100", "110", "120", "130"], currentValue: "100", supportsToggle: false, restartRequired: false, writable: true });
  });

  // parity: P20-101
  it.each<[string, unknown, Json, unknown, Json]>([
    ["hud.dockSizePreset", "l", {}, "l", { hudDockSizePreset: "l" }],
    ["cursor.visible", "toggle", { toggle: true }, false, { cursor: { showPiCursor: false } }],
    ["appearance", "toggle", { toggle: true }, "light", { appearance: "light" }],
    ["voice.ttsEnabled", false, {}, false, { ttsEnabled: false }],
    ["voice.ttsSkipWhileMuted", "toggle", { toggle: true }, true, { ttsSkipWhileMuted: true }],
    ["notifications.notifyOnFailed", false, {}, false, { notifications: { notifyOnFailed: false, notifyOnWaitingForInput: true } }],
    ["notifications.notifyOnWaitingForInput", false, {}, false, { notifications: { notifyOnFailed: true, notifyOnWaitingForInput: false } }],
    ["language", "ko", {}, "ko", { appLanguage: "ko" }],
    ["screenContext.scope", "allScreens", {}, "allScreens", { screenContextScope: "allScreens" }],
    ["screenContext.screenshotQuality", "double", {}, "double", { screenshotQuality: "double" }],
    ["screenContext.attachScreenshotsOnlyWhenInked", true, {}, true, { attachScreenshotsOnlyWhenInked: true }],
    ["text.size", "120", {}, "120", { fontScales: { app: 1.2 } }],
  ])("sets %s: saves it, answers as the Mac app does, and tells the windows", async (key, value, options, expected, file) => {
    const endpoint = await startEndpoint();
    const window = connect(endpoint);
    window.send(register("W"));
    const cli = connect(endpoint);
    await network.quiesce();
    const answer = await cli.ask({ type: "setPickySettings", key, value, caller: "mainAgent", ...options });
    expect(answer.result).toEqual({ key, value: expected, persisted: true, applied: true, restartRequired: false, revision: 1 });
    expect((await cli.ask({ type: "getPickySettings", key })).result).toEqual({ key, value: expected });
    expect(await saved()).toMatchObject(file);
    expect(snapshots(window.client).at(-1)).toMatchObject({ revision: 1, settings: file });
  });

  // parity: P20-102, P20-103
  it("answers requests sent together one by one, and keeps the dock's per-display choices as the Mac does", async () => {
    const cli = connect(await startEndpoint());
    const dock = (value: unknown, options: Json = {}) => cli.ask({ type: "setPickySettings", key: "hud.dockVisible", value, ...options });
    const answers = await Promise.all([dock(false, { displayId: "42" }), dock(false, { displayId: "7" }), dock("toggle", { displayId: "7", toggle: true })]);
    expect(answers.map((answer) => [(answer.result as Json).value, (answer.result as Json).revision])).toEqual([[false, 1], [false, 2], [true, 3]]);
    // The choice that equals the common one is no choice.
    expect(await saved()).toMatchObject({ hudDockVisible: true, hudDockVisibilityByDisplayID: { 42: false } });
    await dock(false);
    expect(await saved()).toMatchObject({ hudDockVisible: false, hudDockVisibilityByDisplayID: {} });
  });

  it.each<[Json, string]>([
    [{ key: "not.a.setting", value: 1 }, "SETTINGS_KEY_UNKNOWN"],
    [{ key: "mainAgent.displayName", value: "x" }, "SETTINGS_KEY_UNKNOWN"],
    [{ key: "language", value: "fr" }, "SETTINGS_VALUE_INVALID"],
    [{ key: "cursor.visible", value: "yes" }, "SETTINGS_VALUE_INVALID"],
    [{ key: "text.size", value: 110 }, "SETTINGS_VALUE_INVALID"],
    [{ key: "language", value: "toggle", toggle: true }, "SETTINGS_TOGGLE_NOT_SUPPORTED"],
    [{ key: "cursor.visible", value: true, displayId: "1" }, "SETTINGS_INVALID_DISPLAY_ID"],
    [{ key: "hud.dockVisible", value: true, displayId: "\\\\.\\DISPLAY1" }, "SETTINGS_INVALID_DISPLAY_ID"],
    [{ key: "hud.dockVisible", value: true, displayId: "4294967296" }, "SETTINGS_INVALID_DISPLAY_ID"],
    [{ key: "ui.theme", value: { colors: {} } }, "UI_THEME_UNAVAILABLE"],
    [{ key: "ui.theme", value: "paper" }, "UI_THEME_INVALID"],
  ])("refuses %o with %s and saves nothing", async (request, code) => {
    const cli = connect(await startEndpoint());
    expect(await cli.ask({ type: "setPickySettings", ...request })).toMatchObject({ type: "error", code });
    await expect(saved()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("shows the theme a Mac saved and can return to Picky's own look", async () => {
    await mkdir(path.dirname(appSettingsPath(root)), { recursive: true });
    await writeFile(appSettingsPath(root), JSON.stringify({ uiTheme: { schemaVersion: 1, name: "Paper", colors: { accent: "#B45309" } } }));
    const cli = connect(await startEndpoint());
    expect((await cli.ask({ type: "getPickySettings", key: "ui.theme" })).result).toMatchObject({ value: { name: "Paper", colors: { accent: "#B45309" } } });
    expect((await cli.ask({ type: "setPickySettings", key: "ui.theme", value: "default" })).result).toMatchObject({ value: null, persisted: true });
    expect(await saved()).not.toHaveProperty("uiTheme");
  });

  it("leaves the core keys to the primary", async () => {
    const cli = connect(await startEndpoint());
    cli.send(registrationCommand("C"));
    await network.quiesce();
    cli.send({ id: "core", protocolVersion: PROTOCOL, type: "setPickySettings", key: "mainAgent.model", value: "x/y" });
    await network.quiesce();
    expect(primary.current.frames.at(-1)).toMatchObject({ id: "core", type: "setPickySettings" });
  });
});
