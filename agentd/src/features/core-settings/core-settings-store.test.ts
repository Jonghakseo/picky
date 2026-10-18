import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CoreSettingsNotSeededError, CoreSettingsStore } from "./core-settings-store.js";
import type { CoreSettingsValues } from "./schema.js";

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
};

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-core-settings-"));
  file = join(dir, "Core", "settings.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("CoreSettingsStore", () => {
  it("starts without settings, keeps the first seed across a restart, and ignores a later seed", async () => {
    const store = new CoreSettingsStore(file);
    await store.ready;
    expect(store.snapshot()).toEqual({ revision: 0 });

    expect(await store.seed(appValues)).toBe(true);
    expect(await store.seed({ ...appValues, "mainAgent.model": "other/model" })).toBe(false);

    const restarted = new CoreSettingsStore(file);
    await restarted.ready;
    expect(restarted.snapshot()).toEqual({ revision: 1, settings: appValues });
  });

  it("rejects an edit before the app hands over its values", async () => {
    const store = new CoreSettingsStore(file);
    await expect(store.update({ "mainAgent.fastMode": true })).rejects.toBeInstanceOf(CoreSettingsNotSeededError);
  });

  it("applies valid edits, keeps the revision for a no-op, and persists every change", async () => {
    const store = new CoreSettingsStore(file);
    await store.seed(appValues);

    expect(await store.update({ "mainAgent.thinkingLevel": "high" })).toMatchObject({ revision: 2, settings: { "mainAgent.thinkingLevel": "high" } });
    expect((await store.update({ "mainAgent.thinkingLevel": "high" })).revision).toBe(2);
    await expect(store.update({ "mainAgent.thinkingLevel": "extreme" } as never)).rejects.toThrow();
    await expect(store.update({ "mainAgent.displayName": "   " })).rejects.toThrow();
    await expect(store.update({ "pickleAgent.defaultCwd": "  " })).rejects.toThrow();
    await expect(store.update({ "hud.dockVisible": true } as never)).rejects.toThrow();

    // A name is stored the way both apps normalize it, and the same tools listed
    // in another order or twice are the same setting.
    expect((await store.update({ "mainAgent.displayName": "  Nori " })).settings?.["mainAgent.displayName"]).toBe("Nori");
    const tools = await store.update({ "mainAgent.disabledBuiltinTools": ["read_picky_user_guide", "picky_screen_overlay", "read_picky_user_guide"] });
    expect(tools).toMatchObject({ revision: 4, settings: { "mainAgent.disabledBuiltinTools": ["picky_screen_overlay", "read_picky_user_guide"] } });
    expect((await store.update({ "mainAgent.disabledBuiltinTools": ["read_picky_user_guide", "picky_screen_overlay"] })).revision).toBe(4);
    // A tier left on automatic is the same whether it is sent as {} or left out.
    expect((await store.update({ "mainAgent.taskModelPresets": { fast: {}, balanced: {} } })).revision).toBe(4);

    const persisted = JSON.parse(await readFile(file, "utf8")) as { revision: number; settings: CoreSettingsValues };
    expect(persisted.revision).toBe(4);
    expect(persisted.settings["mainAgent.thinkingLevel"]).toBe("high");
  });

  it("applies concurrent edits one after another without losing either", async () => {
    const store = new CoreSettingsStore(file);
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

  it("sets a file that is not settings JSON aside instead of overwriting it, so the app can seed again", async () => {
    await new CoreSettingsStore(file).seed(appValues);
    await writeFile(file, "{ truncated");

    const store = new CoreSettingsStore(file, () => 1_000);
    await store.ready;

    expect(store.snapshot()).toEqual({ revision: 0 });
    expect(await readdir(join(dir, "Core"))).toEqual(["settings.json.invalid-1000"]);
    expect(await store.seed(appValues)).toBe(true);
  });

  it("keeps every value it can read when a release adds or changes keys, and the seed fills only the rest", async () => {
    // Written by another build: one key missing (added later), one value this
    // build cannot read, and keys it does not know, one named like an Object member.
    const { "notifications.newPicklesNotifyMacOSOnCompletion": _added, ...older } = appValues;
    await mkdir(join(dir, "Core"), { recursive: true });
    await writeFile(file, JSON.stringify({
      schemaVersion: 1,
      revision: 7,
      settings: { ...older, "mainAgent.model": "anthropic/claude", "mainAgent.thinkingLevel": "ultra", "future.key": 1, constructor: 2 },
    }));

    const store = new CoreSettingsStore(file);
    await store.ready;
    expect(store.snapshot()).toEqual({ revision: 7 });
    await expect(store.update({ "mainAgent.fastMode": true })).rejects.toBeInstanceOf(CoreSettingsNotSeededError);

    expect(await store.seed({ ...appValues, "notifications.newPicklesNotifyMacOSOnCompletion": true })).toBe(true);
    const expected = { ...appValues, "mainAgent.model": "anthropic/claude", "notifications.newPicklesNotifyMacOSOnCompletion": true };
    expect(store.snapshot()).toEqual({ revision: 8, settings: expected });

    const restarted = new CoreSettingsStore(file);
    await restarted.ready;
    expect(restarted.snapshot()).toEqual({ revision: 8, settings: expected });
    expect(await readdir(join(dir, "Core"))).toEqual(["settings.json"]);
  });
});
