import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testPath } from "../__tests__/test-path.js";
import { PickleFoldersStore, pickleFoldersPath } from "./pickle-folders-store.js";
import { recordFolder } from "./pickle-folders-policy.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-host-pickle-folders-"));
  file = pickleFoldersPath(root);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("pickle folders store", () => {
  it("lives next to the daemon registry and starts unseeded and empty", async () => {
    expect(file).toBe(path.join(root, "Host", "pickle-folders.json"));
    const store = new PickleFoldersStore(file);
    await store.ready;
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, folders: { pinned: [], recent: [] } });
  });

  it("takes the first seed normalized, once, and keeps it across a restart", async () => {
    const store = new PickleFoldersStore(file, testPath("/Users/example"));
    const first = await store.seed({ pinned: ["~/a", testPath("/b/")], recent: [testPath("/b"), testPath("/c"), testPath("/c/")] });
    expect(first.changed).toBe(true);
    expect(first.snapshot).toEqual({ revision: 1, seeded: true, folders: { pinned: [testPath("/Users/example/a"), testPath("/b")], recent: [testPath("/c")] } });
    const second = await store.seed({ pinned: [testPath("/other")], recent: [] });
    expect(second.changed).toBe(false);
    expect(second.snapshot).toEqual(first.snapshot);

    const reopened = new PickleFoldersStore(file, testPath("/Users/example"));
    await reopened.ready;
    expect(reopened.snapshot()).toEqual(first.snapshot);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ version: 1, revision: 1, seeded: true, folders: { pinned: [testPath("/Users/example/a"), testPath("/b")] } });
  });

  it("writes each change once and not at all for a change that changes nothing", async () => {
    const store = new PickleFoldersStore(file);
    await store.seed({ pinned: [], recent: [testPath("/a")] });
    const unchanged = await store.update((folders) => recordFolder(folders, testPath("/a")));
    expect(unchanged.revision).toBe(1);
    const changed = await store.update((folders) => recordFolder(folders, testPath("/b")));
    expect(changed).toEqual({ revision: 2, seeded: true, folders: { pinned: [], recent: [testPath("/b"), testPath("/a")] } });
  });

  it("moves a file it cannot read aside and starts unseeded", async () => {
    const store = new PickleFoldersStore(file);
    await store.seed({ pinned: [testPath("/a")], recent: [] });
    await writeFile(file, "{ not json");
    const reopened = new PickleFoldersStore(file, undefined, () => 123);
    await reopened.ready;
    expect(reopened.snapshot()).toEqual({ revision: 0, seeded: false, folders: { pinned: [], recent: [] } });
    expect(await readdir(path.dirname(file))).toContain("pickle-folders.json.corrupt-123");
  });

  it("refuses an offer that is not two lists of strings, and stays unseeded", async () => {
    const store = new PickleFoldersStore(file);
    await expect(store.seed({ pinned: "x" })).rejects.toThrow();
    expect(store.snapshot().seeded).toBe(false);
  });
});
