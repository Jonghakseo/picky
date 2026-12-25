import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testPath } from "../__tests__/test-path.js";
import type { PickleFoldersCommand, PickleFoldersErrorCode } from "./pickle-folders-protocol.js";
import { frequentFolders } from "./pickle-folders-policy.js";
import { PickleFoldersService, type PickleFoldersClient } from "./pickle-folders-service.js";
import { PickleFoldersStore, pickleFoldersPath, type PickleFoldersSnapshot } from "./pickle-folders-store.js";

const PROTOCOL = "2026-08-25";
const HOME = testPath("/Users/example");

type Sent =
  | { kind: "snapshot"; snapshot: PickleFoldersSnapshot; commandId?: string }
  | { kind: "ack"; commandId: string }
  | { kind: "error"; commandId: string; code: PickleFoldersErrorCode };

class Recorder implements PickleFoldersClient {
  readonly sent: Sent[] = [];
  sendPickleFoldersSnapshot(snapshot: PickleFoldersSnapshot, commandId?: string): void { this.sent.push({ kind: "snapshot", snapshot, ...(commandId ? { commandId } : {}) }); }
  ackPickleFoldersCommand(commandId: string): void { this.sent.push({ kind: "ack", commandId }); }
  failPickleFoldersCommand(commandId: string, code: PickleFoldersErrorCode): void { this.sent.push({ kind: "error", commandId, code }); }
  snapshots(): PickleFoldersSnapshot[] { return this.sent.flatMap((item) => (item.kind === "snapshot" ? [item.snapshot] : [])); }
  latest(): { pinned: readonly string[]; recent: readonly string[] } | undefined {
    const folders = this.snapshots().at(-1)?.folders;
    return folders && { pinned: folders.pinned, recent: folders.recent };
  }
}

let root: string;
let store: PickleFoldersStore;
let service: PickleFoldersService;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-folders-service-"));
  store = new PickleFoldersStore(pickleFoldersPath(root), HOME);
  await store.ready;
  service = new PickleFoldersService({ store, home: HOME });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

let nextId = 0;
function command<T extends PickleFoldersCommand["type"]>(type: T, fields: Omit<Extract<PickleFoldersCommand, { type: T }>, "id" | "protocolVersion" | "type">): Extract<PickleFoldersCommand, { type: T }> {
  nextId += 1;
  return { id: `cmd-${nextId}`, protocolVersion: PROTOCOL, type, ...fields } as unknown as Extract<PickleFoldersCommand, { type: T }>;
}

describe("pickle folders service", () => {
  it("gives a client the stored snapshot first, and only once", () => {
    const client = new Recorder();
    service.attach(client);
    service.attach(client);
    expect(client.sent).toEqual([{ kind: "snapshot", snapshot: { revision: 0, seeded: false, folders: { pinned: [], recent: [] } } }]);
  });

  it("refuses changes before the seed and leaves nothing behind", async () => {
    const client = new Recorder();
    service.attach(client);
    const record = command("recordPickleFolder", { cwd: testPath("/a") });
    await service.handle(client, record);
    expect(client.sent.at(-1)).toEqual({ kind: "error", commandId: record.id, code: "pickleFoldersNotSeeded" });
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, folders: { pinned: [], recent: [] } });
  });

  it("answers the seed with the snapshot that carries its id, then the ack, and ignores a second offer", async () => {
    const client = new Recorder();
    service.attach(client);
    const first = command("seedPickleFolders", { pinned: [testPath("/p")], recent: [testPath("/r")] });
    await service.handle(client, first);
    expect(client.sent.slice(1)).toEqual([
      { kind: "snapshot", snapshot: { revision: 1, seeded: true, folders: { pinned: [testPath("/p")], recent: [testPath("/r")] } }, commandId: first.id },
      { kind: "ack", commandId: first.id },
    ]);
    const second = command("seedPickleFolders", { pinned: [], recent: [] });
    await service.handle(client, second);
    expect(client.latest()).toEqual({ pinned: [testPath("/p")], recent: [testPath("/r")] });
    expect(store.snapshot().revision).toBe(1);
  });

  // parity: P11-301
  it("records, removes, pins, unpins, and reorders, and tells every client", async () => {
    const actor = new Recorder();
    const watcher = new Recorder();
    service.attach(actor);
    service.attach(watcher);
    await service.handle(actor, command("seedPickleFolders", { pinned: [testPath("/p/a"), testPath("/p/b")], recent: [testPath("/r/1")] }));
    await service.handle(actor, command("recordPickleFolder", { cwd: "~/work" }));
    expect(watcher.latest()).toEqual({ pinned: [testPath("/p/a"), testPath("/p/b")], recent: [testPath("/Users/example/work"), testPath("/r/1")] });
    await service.handle(actor, command("pinPickleFolder", { cwd: testPath("/r/1") }));
    await service.handle(actor, command("reorderPinnedPickleFolders", { cwds: [testPath("/r/1"), testPath("/p/b")] }));
    expect(watcher.latest()).toEqual({ pinned: [testPath("/r/1"), testPath("/p/b"), testPath("/p/a")], recent: [testPath("/Users/example/work")] });
    await service.handle(actor, command("unpinPickleFolder", { cwd: testPath("/p/a") }));
    await service.handle(actor, command("removeRecentPickleFolder", { cwd: testPath("/Users/example/work") }));
    expect(watcher.latest()).toEqual({ pinned: [testPath("/r/1"), testPath("/p/b")], recent: [testPath("/p/a")] });
    // The watcher's copy of a change it did not ask for has no command id.
    expect(watcher.sent.filter((item) => item.kind === "snapshot" && item.commandId !== undefined)).toEqual([]);
  });

  it("answers a command that changes nothing without a new revision, and never sends the others a repeat", async () => {
    const actor = new Recorder();
    const watcher = new Recorder();
    service.attach(actor);
    service.attach(watcher);
    await service.handle(actor, command("seedPickleFolders", { pinned: [], recent: [testPath("/r")] }));
    const noop = command("removeRecentPickleFolder", { cwd: testPath("/not-recent") });
    await service.handle(actor, noop);
    expect(actor.sent.slice(-2)).toMatchObject([{ kind: "snapshot", commandId: noop.id }, { kind: "ack", commandId: noop.id }]);
    expect(store.snapshot().revision).toBe(1);
    expect(watcher.snapshots().map((snapshot) => snapshot.revision)).toEqual([0, 1]);
  });

  it("applies commands from two clients in arrival order, never showing revisions backwards", async () => {
    const a = new Recorder();
    const b = new Recorder();
    service.attach(a);
    service.attach(b);
    await service.handle(a, command("seedPickleFolders", { pinned: [], recent: [] }));
    await Promise.all([service.handle(a, command("recordPickleFolder", { cwd: testPath("/one") })), service.handle(b, command("recordPickleFolder", { cwd: testPath("/two") }))]);
    expect(store.snapshot().folders.recent).toEqual([testPath("/two"), testPath("/one")]);
    for (const recorder of [a, b]) {
      const revisions = recorder.snapshots().map((snapshot) => snapshot.revision);
      expect(revisions).toEqual([...revisions].sort((x, y) => x - y));
    }
  });

  it("makes a folder frequent once Pickles were started in it three times, whoever created them", async () => {
    let now = 1_000_000;
    service = new PickleFoldersService({ store, home: HOME, now: () => now });
    const app = new Recorder();
    service.attach(app);
    await service.handle(app, command("seedPickleFolders", { pinned: [], recent: [] }));
    await service.handle(app, command("recordPickleFolder", { cwd: testPath("/work") }));
    now += 1;
    await service.recordPickleStart(testPath("/work"));
    expect(frequentFolders(store.snapshot().folders, now)).toEqual([]);
    now += 1;
    await service.recordPickleStart(testPath("/work/"));
    expect(frequentFolders(store.snapshot().folders, now)).toEqual([testPath("/work")]);
    // A start the Host recorded reaches the app as an unprompted change.
    expect(app.sent.at(-1)).toEqual({ kind: "snapshot", snapshot: store.snapshot() });
    expect(app.latest()).toEqual({ pinned: [], recent: [testPath("/work")] });

    await service.handle(app, command("forgetFrequentPickleFolder", { cwd: testPath("/work") }));
    expect(frequentFolders(store.snapshot().folders, now)).toEqual([]);
    expect(store.snapshot().folders.recent).toEqual([testPath("/work")]);
  });

  it("records a Host-created Pickle as recent, and records nothing before the app seeded the lists", async () => {
    const app = new Recorder();
    service.attach(app);
    await service.recordPickleStart(testPath("/early"));
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, folders: { pinned: [], recent: [] } });
    await service.handle(app, command("seedPickleFolders", { pinned: [], recent: [testPath("/r")] }));
    await service.recordPickleStart(testPath("/cli"));
    expect(app.latest()).toEqual({ pinned: [], recent: [testPath("/cli"), testPath("/r")] });
  });
});
