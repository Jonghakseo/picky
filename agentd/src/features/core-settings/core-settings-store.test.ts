import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CoreSettingsStore } from "./core-settings-store.js";
import { defaultCoreSettings } from "./defaults.js";
import { CORE_SETTING_KEYS, type CoreSettingsValues } from "./schema.js";

const appValues: CoreSettingsValues = {
  "mainAgent.model": "openai-codex/gpt-5.5",
  "mainAgent.thinkingLevel": "medium",
  "mainAgent.fastMode": false,
  "pickleAgent.model": "",
  "pickleAgent.thinkingLevel": "automatic",
  "notifications.newPicklesNotifyMainOnCompletion": true,
  "notifications.newPicklesNotifyMacOSOnCompletion": false,
  "mainAgent.displayName": "Picky",
  "mainAgent.disabledBuiltinTools": [],
  "mainAgent.taskModelPresets": {},
  "pickleAgent.defaultCwd": "/tmp/pickles",
  "memory.cleanupModel": "",
  "meetingNotes.model": "",
  "pickleAgent.autoName": true,
  "pickleAgent.autoNameModel": "",
  "pickleAgent.autoRoute": false,
  "pickleAgent.autoRouteModel": "",
  "virtualMeeting.model": "",
};

let dir: string;
let file: string;
let defaults: CoreSettingsValues;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-core-settings-"));
  file = join(dir, "Core", "settings.json");
  defaults = defaultCoreSettings(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function openStore(now?: () => number): Promise<CoreSettingsStore> {
  const store = new CoreSettingsStore(file, defaults, now);
  await store.ready;
  return store;
}

describe("CoreSettingsStore", () => {
  it("starts from the defaults with every key unset, and keeps the app's hand-over across a restart", async () => {
    const store = await openStore();
    expect(store.snapshot()).toEqual({ revision: 0, settings: defaults, unsetKeys: CORE_SETTING_KEYS });

    expect(await store.seed(appValues)).toEqual({ changed: true, defaulted: [] });
    // Every key is set now, so a second hand-over changes nothing.
    expect(await store.seed({ ...appValues, "mainAgent.model": "other/model" })).toEqual({ changed: false, defaulted: [] });

    const restarted = await openStore();
    expect(restarted.snapshot()).toEqual({ revision: 1, settings: appValues, unsetKeys: [] });
  });

  // parity: P23-196
  it("lets a value set before the hand-over win, and keeps the default for a handed-over value it cannot use", async () => {
    const store = await openStore();
    await store.update({ "mainAgent.model": "anthropic/claude" });

    const result = await store.seed({ ...appValues, "mainAgent.thinkingLevel": "ultra", "future.key": 1 });

    expect(result).toEqual({ changed: true, defaulted: ["mainAgent.thinkingLevel"] });
    expect(store.snapshot()).toEqual({
      revision: 2,
      settings: { ...appValues, "mainAgent.model": "anthropic/claude", "mainAgent.thinkingLevel": defaults["mainAgent.thinkingLevel"] },
      unsetKeys: [],
    });
  });

  it("applies valid edits before and after the hand-over, keeps the revision for a no-op, and persists every change", async () => {
    const store = await openStore();

    // Setting a key to its default still sets it, so the hand-over will not replace it.
    expect(await store.update({ "mainAgent.fastMode": false })).toMatchObject({ revision: 1, unsetKeys: CORE_SETTING_KEYS.filter((key) => key !== "mainAgent.fastMode") });
    expect((await store.update({ "mainAgent.fastMode": false })).revision).toBe(1);
    await store.seed({ ...appValues, "mainAgent.fastMode": true });
    expect(store.snapshot().settings["mainAgent.fastMode"]).toBe(false);

    expect(await store.update({ "mainAgent.thinkingLevel": "high" })).toMatchObject({ revision: 3, settings: { "mainAgent.thinkingLevel": "high" } });
    await expect(store.update({ "mainAgent.thinkingLevel": "extreme" } as never)).rejects.toThrow();
    await expect(store.update({ "mainAgent.displayName": "   " })).rejects.toThrow();
    await expect(store.update({ "pickleAgent.defaultCwd": "  " })).rejects.toThrow();
    await expect(store.update({ "hud.dockVisible": true } as never)).rejects.toThrow();

    // A name is stored the way both apps normalize it, and the same tools listed
    // in another order or twice are the same setting.
    expect((await store.update({ "mainAgent.displayName": "  Nori " })).settings["mainAgent.displayName"]).toBe("Nori");
    const tools = await store.update({ "mainAgent.disabledBuiltinTools": ["read_picky_user_guide", "picky_screen_overlay", "read_picky_user_guide"] });
    expect(tools).toMatchObject({ revision: 5, settings: { "mainAgent.disabledBuiltinTools": ["picky_screen_overlay", "read_picky_user_guide"] } });
    expect((await store.update({ "mainAgent.disabledBuiltinTools": ["read_picky_user_guide", "picky_screen_overlay"] })).revision).toBe(5);
    // A tier left on automatic is the same whether it is sent as {} or left out.
    expect((await store.update({ "mainAgent.taskModelPresets": { fast: {}, balanced: {} } })).revision).toBe(5);

    const persisted = JSON.parse(await readFile(file, "utf8")) as { revision: number; settings: CoreSettingsValues };
    expect(persisted.revision).toBe(5);
    expect(persisted.settings["mainAgent.thinkingLevel"]).toBe("high");
  });

  it("applies concurrent edits one after another without losing either", async () => {
    const store = await openStore();
    await store.seed(appValues);

    await Promise.all([
      store.update({ "mainAgent.fastMode": true }),
      store.update({ "pickleAgent.model": "anthropic/claude" }),
    ]);

    expect(store.snapshot()).toMatchObject({
      revision: 3,
      settings: { "mainAgent.fastMode": true, "pickleAgent.model": "anthropic/claude" },
    });
  });

  it("sets a file that is not settings JSON aside instead of overwriting it, and starts from the defaults", async () => {
    await (await openStore()).seed(appValues);
    await writeFile(file, "{ truncated");

    const store = await openStore(() => 1_000);

    expect(store.snapshot()).toEqual({ revision: 0, settings: defaults, unsetKeys: CORE_SETTING_KEYS });
    expect(await readdir(join(dir, "Core"))).toEqual(["settings.json.invalid-1000"]);
    expect((await store.seed(appValues)).changed).toBe(true);
  });

  it("keeps every value it can read when a release adds or changes keys, and the hand-over fills only the rest", async () => {
    // Written by another build: one key missing (added later), one value this
    // build cannot read, and keys it does not know, one named like an Object member.
    const { "notifications.newPicklesNotifyMacOSOnCompletion": _added, ...older } = appValues;
    await mkdir(join(dir, "Core"), { recursive: true });
    await writeFile(file, JSON.stringify({
      schemaVersion: 1,
      revision: 7,
      settings: { ...older, "mainAgent.model": "anthropic/claude", "mainAgent.thinkingLevel": "ultra", "future.key": 1, constructor: 2 },
    }));

    const store = await openStore();
    expect(store.snapshot()).toMatchObject({
      revision: 7,
      settings: { "mainAgent.model": "anthropic/claude", "mainAgent.thinkingLevel": defaults["mainAgent.thinkingLevel"] },
      unsetKeys: ["mainAgent.thinkingLevel", "notifications.newPicklesNotifyMacOSOnCompletion"],
    });

    expect(await store.seed({ ...appValues, "notifications.newPicklesNotifyMacOSOnCompletion": true })).toEqual({ changed: true, defaulted: [] });
    const expected = { ...appValues, "mainAgent.model": "anthropic/claude", "notifications.newPicklesNotifyMacOSOnCompletion": true };
    expect(store.snapshot()).toEqual({ revision: 8, settings: expected, unsetKeys: [] });

    const restarted = await openStore();
    expect(restarted.snapshot()).toEqual({ revision: 8, settings: expected, unsetKeys: [] });
    expect(await readdir(join(dir, "Core"))).toEqual(["settings.json"]);
  });
});
