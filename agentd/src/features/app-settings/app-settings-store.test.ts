import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appSettingsPath, readAppLaunchSettings } from "../../host/background-environment.js";
import { AppSettingsStore } from "./app-settings-store.js";
import { APP_SETTINGS_CATALOG, AppSettingsSchema } from "./catalog.generated.js";
import { applyAppSettingChanges, type AppSettingChange } from "./change-rules.js";
import { readAppSettings } from "./read-settings.js";

/** A settings file, and what it must read as. The Swift decoder is held to the same files (`contracts/app-settings/`). */
interface SettingsCase {
  systemLanguages: string[];
  file: Record<string, unknown> | null;
  settings: Record<string, unknown>;
  unreadable: string[];
  changes?: AppSettingChange[];
  saved?: Record<string, unknown>;
}

const contracts = path.join(process.cwd(), "..", "contracts", "app-settings");
const caseNames = readdirSync(contracts);

function settingsCase(name: string, appSupportDir: string): SettingsCase {
  const parsed = JSON.parse(readFileSync(path.join(contracts, name), "utf8")) as SettingsCase;
  if (parsed.settings.mainAgentCwd === "{appSupport}/Workspace") parsed.settings.mainAgentCwd = path.join(appSupportDir, "Workspace");
  return parsed;
}

let root: string;
let file: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-app-settings-"));
  file = appSettingsPath(root);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function openStore(systemLanguages: string[] = ["en-US"]): Promise<AppSettingsStore> {
  const store = new AppSettingsStore({ file, context: { appSupportDir: root, systemLanguages: () => systemLanguages } });
  await store.ready;
  return store;
}

async function writeSettings(content: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
}

const savedFile = async (): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
const change = (store: AppSettingsStore, ...changes: AppSettingChange[]) => store.update((settings) => applyAppSettingChanges(settings, changes));

describe("the settings file of the Mac app", () => {
  // parity: P20-004, P20-013, P20-031, P20-032, P20-048, P20-052, P20-060, P20-065, P20-073
  it.each(caseNames)("%s reads as the Mac app reads it, and saving one change keeps the rest", async (name) => {
    const expected = settingsCase(name, root);
    const read = readAppSettings(expected.file ?? undefined, { appSupportDir: root, systemLanguages: () => expected.systemLanguages });
    expect(read.settings).toEqual(expected.settings);
    expect([...read.unreadable].sort()).toEqual([...expected.unreadable].sort());
    // What is read is what a client is sent: valid as it stands.
    expect(AppSettingsSchema.parse(read.settings)).toEqual(read.settings);

    if (!expected.changes) return;
    await writeSettings(expected.file);
    const store = await openStore(expected.systemLanguages);
    await change(store, ...expected.changes);
    expect(await savedFile()).toEqual(expected.saved);
  });

  it("current-mac.json holds every key of the catalog, so none can change unseen", () => {
    expect(Object.keys(settingsCase("current-mac.json", root).file ?? {}).sort()).toEqual(Object.keys(APP_SETTINGS_CATALOG).sort());
  });

  // The primary's core settings, documents the Host keeps, and what only a Mac has are not this service's to offer.
  it("offers no key that has another owner", () => {
    const offered = Object.keys(AppSettingsSchema.shape);
    for (const key of ["mainAgentModelPattern", "defaultCwd", "dockLayout", "recentPickleCwds", "loginItemChoiceRecorded", "updateChannel", "deviceControlBlockedBundleIDs", "logPath"]) expect(offered).not.toContain(key);
    expect(offered).toEqual(expect.arrayContaining(["remoteAccess", "mainAgentCwd", "sttProvider", "notifications"]));
  });
});

describe("AppSettingsStore", () => {
  // parity: P20-096
  it("saves the first change of a fresh install as a whole file with sorted keys, which reads the same after a restart", async () => {
    const store = await openStore();
    expect(store.snapshot()).toMatchObject({ revision: 0, file: "fresh", settings: { mainAgentNameSetupCompleted: false, onboardingProgress: { practiceStarted: false } } });

    const saved = await change(store, { path: ["ttsEnabled"], value: false });

    expect(saved).toMatchObject({ revision: 1, file: "saved", settings: { ttsEnabled: false } });
    // First-run setup is still open: a file without these two would read as an old user's.
    expect((await openStore()).snapshot().settings).toEqual(saved.settings);
    expect(saved.settings.onboardingProgress).toEqual({ practiceStarted: false });
    const keys = Object.keys(await savedFile());
    expect(keys).toEqual([...keys].sort());
    expect(await readdir(path.dirname(file))).toEqual(["settings.json"]);
  });

  it("writes a file the background Host's reader understands", async () => {
    const work = path.join(root, "Work");
    await mkdir(work);
    await change(await openStore(), { path: ["mainAgentCwd"], value: work }, { path: ["archivedPickleAutoDeleteEnabled"], value: false });
    expect(readAppLaunchSettings(root)).toEqual({ mainAgentCwd: work, piBinaryPath: "", piCodingAgentDir: "", archivedPickleAutoDeleteEnabled: false });
  });

  // parity: P20-086, P20-090
  it("applies edits made at the same time one after another, and starts from what the file says now", async () => {
    const store = await openStore();
    await Promise.all([
      change(store, { path: ["cursor", "showPiCursor"], value: false }),
      change(store, { path: ["cursor", "enableIdleAnimations"], value: false }),
      change(store, { path: ["appearance"], value: "light" }),
    ]);
    await writeSettings({ ...(await savedFile()), reviewWrapsLines: true });

    const after = await change(store, { path: ["appLanguage"], value: "ko" });

    expect(after.settings).toMatchObject({
      cursor: { showPiCursor: false, enableFollowSpringAnimation: true, enableIdleAnimations: false }, appearance: "light", reviewWrapsLines: true, appLanguage: "ko",
    });
    expect(after.revision).toBe(4);
  });

  it("writes nothing and keeps the revision for a change that changes nothing or is refused", async () => {
    const store = await openStore();
    expect(await change(store, { path: ["ttsEnabled"], value: true })).toMatchObject({ revision: 0, file: "fresh" });
    await expect(change(store, { path: ["ttsEnabled"], value: false }, { path: ["appearance"], value: "sepia" })).rejects.toMatchObject({ code: "appSettingsInvalidValue" });
    expect(store.snapshot()).toMatchObject({ revision: 0, settings: { ttsEnabled: true } });
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  // parity: P20-094
  it.each(["{ truncated", "[]", ""])("never writes over a file that is not settings (%j), and takes it again once it is repaired", async (content) => {
    await writeSettings(content);
    const store = await openStore();
    expect(store.snapshot().file).toBe("unreadable");
    await expect(change(store, { path: ["ttsEnabled"], value: false })).rejects.toMatchObject({ code: "appSettingsUnreadable" });
    expect(await readFile(file, "utf8")).toBe(content);

    await writeSettings({ appearance: "light" });
    expect(await change(store, { path: ["ttsEnabled"], value: false })).toMatchObject({ file: "saved", settings: { appearance: "light", ttsEnabled: false } });
  });

  // parity: P26-046
  it("counts setup milestones it cannot read, or an end only a newer build knows, as finished", async () => {
    for (const onboardingProgress of ["oops", { completion: "somethingNewer" }, undefined]) {
      await writeSettings({ appearance: "light", onboardingProgress });
      expect((await openStore()).snapshot().settings.onboardingProgress).toEqual({ practiceStarted: false, completion: "legacy" });
    }
  });

  it("reports a save that failed and keeps showing what is saved", async () => {
    const store = await openStore();
    // A file where the folder should be.
    await writeFile(path.dirname(file), "");
    await expect(change(store, { path: ["ttsEnabled"], value: false })).rejects.toMatchObject({ code: expect.stringMatching(/^appSettings(WriteFailed|Unreadable)$/) });
    expect(store.snapshot().settings.ttsEnabled).toBe(true);
  });
});
