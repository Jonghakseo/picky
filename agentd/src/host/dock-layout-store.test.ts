import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { createGroup, type DockLayout } from "./dock-layout-policy.js";
import { DockLayoutStore, dockLayoutPath } from "./dock-layout-store.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-host-dock-layout-"));
  file = dockLayoutPath(root);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const offered: DockLayout = {
  entries: [
    { kind: "session", id: "a" },
    { kind: "group", group: { id: "G", name: "Work", colorRaw: 2, memberSessionIDs: ["b"], isCollapsed: true } },
  ],
};
const append = (id: string) => (layout: DockLayout): DockLayout => ({ entries: [...layout.entries, { kind: "session", id }] });

describe("dock layout store", () => {
  it("lives next to the daemon registry", () => {
    expect(file).toBe(path.join(root, "Host", "dock-layout.json"));
  });

  it("starts unseeded and empty when there is no file", async () => {
    const store = new DockLayoutStore(file);
    await store.ready;
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, layout: { entries: [] } });
  });

  // parity: P23-173
  it("takes the first seed, marks it seeded, and keeps it across a restart", async () => {
    const store = new DockLayoutStore(file);
    const result = await store.seed(offered);
    expect(result.changed).toBe(true);
    expect(result.snapshot).toEqual({ revision: 1, seeded: true, layout: offered });

    const reopened = new DockLayoutStore(file);
    await reopened.ready;
    expect(reopened.snapshot()).toEqual({ revision: 1, seeded: true, layout: offered });
  });

  // parity: P23-175
  it("ignores a second seed and returns what it holds, so two clients cannot both win", async () => {
    const store = new DockLayoutStore(file);
    await store.seed(offered);
    const second = await store.seed({ entries: [{ kind: "session", id: "other" }] });
    expect(second.changed).toBe(false);
    expect(second.snapshot).toEqual({ revision: 1, seeded: true, layout: offered });
  });

  // parity: P23-175
  it("treats an intentionally empty seeded dock as seeded, not as waiting for a seed", async () => {
    const store = new DockLayoutStore(file);
    await store.seed({ entries: [] });
    const result = await store.seed(offered);
    expect(result.changed).toBe(false);
    expect(result.snapshot).toEqual({ revision: 1, seeded: true, layout: { entries: [] } });
  });

  it("rejects an invalid seed and stays unseeded so the app can offer a good copy", async () => {
    const store = new DockLayoutStore(file);
    await expect(store.seed({ entries: [{ kind: "divider" }] })).rejects.toThrow();
    expect(store.snapshot().seeded).toBe(false);
    expect((await store.seed(offered)).changed).toBe(true);
  });

  it("grows the revision by one per change and keeps it when a change leaves the layout as it was", async () => {
    const store = new DockLayoutStore(file);
    await store.seed(offered);
    expect((await store.update(append("c"))).revision).toBe(2);
    expect((await store.update((layout) => layout)).revision).toBe(2);
    expect((await store.update((layout) => ({ entries: [...layout.entries] }))).revision).toBe(2);
    expect((await store.update(append("d"))).revision).toBe(3);
  });

  it("runs concurrent changes one at a time in arrival order, each on the result of the one before", async () => {
    const store = new DockLayoutStore(file);
    await store.seed({ entries: [] });
    const snapshots = await Promise.all(["1", "2", "3", "4", "5"].map((id) => store.update(append(id))));
    expect(snapshots.map((snapshot) => snapshot.revision)).toEqual([2, 3, 4, 5, 6]);
    expect(store.snapshot().layout.entries.map((entry) => (entry.kind === "session" ? entry.id : entry.group.id))).toEqual(["1", "2", "3", "4", "5"]);

    const reopened = new DockLayoutStore(file);
    await reopened.ready;
    expect(reopened.snapshot()).toEqual(store.snapshot());
  });

  it("does not change the seeded flag when a change arrives before the seed", async () => {
    const store = new DockLayoutStore(file);
    const snapshot = await store.update((layout) => createGroup(layout, { id: "G", name: "Early", colorRaw: 0 }));
    expect(snapshot.seeded).toBe(false);
    expect(snapshot.revision).toBe(1);
  });

  it("writes a private file atomically and leaves no temporary file behind", async () => {
    const store = new DockLayoutStore(file);
    await store.seed(offered);
    await store.update(append("c"));
    expect(await readdir(path.dirname(file))).toEqual(["dock-layout.json"]);
    expectPrivateToUser(file);
    expectPrivateToUser(path.dirname(file));
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ version: 1, revision: 2, seeded: true });
  });

  it("moves a file that is not JSON aside and starts unseeded", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "{ not json");
    const store = new DockLayoutStore(file, () => 42);
    await store.ready;
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, layout: { entries: [] } });
    expect((await readdir(path.dirname(file))).sort()).toEqual(["dock-layout.json.corrupt-42"]);
    expect((await store.seed(offered)).changed).toBe(true);
  });

  it("moves a file that fails validation aside, whether the version or the layout is wrong", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ version: 2, revision: 3, seeded: true, layout: { entries: [] } }));
    const futureVersion = new DockLayoutStore(file, () => 1);
    await futureVersion.ready;
    expect(futureVersion.snapshot().seeded).toBe(false);

    await writeFile(file, JSON.stringify({ version: 1, revision: 3, seeded: true, layout: { entries: [{ kind: "divider" }] } }));
    const badLayout = new DockLayoutStore(file, () => 2);
    await badLayout.ready;
    expect(badLayout.snapshot()).toEqual({ revision: 0, seeded: false, layout: { entries: [] } });
    expect((await readdir(path.dirname(file))).sort()).toEqual(["dock-layout.json.corrupt-1", "dock-layout.json.corrupt-2"]);
  });

  it("publishes a change only after it is on disk, and a failed write leaves the previous layout", async () => {
    // A file where the Host directory should be makes every write fail.
    await writeFile(path.join(root, "Host"), "in the way");
    const store = new DockLayoutStore(file);
    await expect(store.seed(offered)).rejects.toThrow();
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, layout: { entries: [] } });

    // The queue keeps working once the obstacle is gone.
    await rm(path.join(root, "Host"));
    expect((await store.seed(offered)).changed).toBe(true);
  });
});
