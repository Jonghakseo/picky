import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DockEntry, DockLayout } from "./dock-layout-policy.js";
import type { DockLayoutCommand, DockLayoutErrorCode } from "./dock-layout-protocol.js";
import { DockLayoutService, type DockLayoutClient } from "./dock-layout-service.js";
import { DockLayoutStore, dockLayoutPath, type DockLayoutSnapshot } from "./dock-layout-store.js";
import { childDaemonId, PRIMARY_DAEMON, SessionDirectory } from "./session-directory.js";

const PROTOCOL = "2026-08-25";

const s = (id: string): DockEntry => ({ kind: "session", id });
const g = (id: string, members: string[] = []): DockEntry => ({ kind: "group", group: { id, name: id, colorRaw: 6, memberSessionIDs: members, isCollapsed: false } });
const layoutOf = (...entries: DockEntry[]): DockLayout => ({ entries });

/** What a client was sent, in order. */
type Sent =
  | { kind: "snapshot"; snapshot: DockLayoutSnapshot; commandId?: string }
  | { kind: "ack"; commandId: string }
  | { kind: "error"; commandId: string; code: DockLayoutErrorCode };

class Recorder implements DockLayoutClient {
  readonly sent: Sent[] = [];
  sendDockLayoutSnapshot(snapshot: DockLayoutSnapshot, commandId?: string): void {
    this.sent.push({ kind: "snapshot", snapshot, ...(commandId ? { commandId } : {}) });
  }
  ackDockLayoutCommand(commandId: string): void {
    this.sent.push({ kind: "ack", commandId });
  }
  failDockLayoutCommand(commandId: string, code: DockLayoutErrorCode): void {
    this.sent.push({ kind: "error", commandId, code });
  }
  snapshots(): DockLayoutSnapshot[] {
    return this.sent.flatMap((item) => (item.kind === "snapshot" ? [item.snapshot] : []));
  }
  /** The newest layout the client was given, as its ids top to bottom (a group is `G[members]`). */
  shape(): string[] {
    return shapeOf(this.snapshots().at(-1)?.layout ?? layoutOf());
  }
}

function shapeOf(layout: DockLayout): string[] {
  return layout.entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberSessionIDs.join(",")}]`));
}

let root: string;
let store: DockLayoutStore;
let directory: SessionDirectory;
let children: Array<{ sessionId: string; generation: number; port: number }>;
/** False while a Host that restarted has not yet started the returns of the sessions the primary still has lent. */
let restartReconciled: boolean;
let service: DockLayoutService;
let epochRevision = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-dock-layout-service-"));
  store = new DockLayoutStore(dockLayoutPath(root));
  await store.ready;
  directory = new SessionDirectory("host-test");
  children = [];
  restartReconciled = true;
  epochRevision = 0;
  service = new DockLayoutService({ store, directory, topology: { liveChildren: () => children, restartReconciled: () => restartReconciled } });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** A daemon reports a session and clients are given its frame. */
function report(sessionId: string, daemon = PRIMARY_DAEMON): void {
  epochRevision += 1;
  directory.admit({ daemon, owner: daemon, sessionId, epoch: `${daemon}-epoch`, revision: epochRevision });
}

let nextId = 0;
function command<T extends DockLayoutCommand["type"]>(type: T, fields: Omit<Extract<DockLayoutCommand, { type: T }>, "id" | "protocolVersion" | "type">): Extract<DockLayoutCommand, { type: T }> {
  nextId += 1;
  return { id: `cmd-${nextId}`, protocolVersion: PROTOCOL, type, ...fields } as unknown as Extract<DockLayoutCommand, { type: T }>;
}

async function seedWith(client: DockLayoutClient, layout: DockLayout): Promise<void> {
  await service.handle(client, command("seedDockLayout", { layout }));
}

/** The background work the Host starts itself (append, prune) has no promise to await. */
async function settled(check: () => void): Promise<void> {
  await vi.waitFor(check, { timeout: 2_000 });
}

/**
 * Waits until every change the service queued before this call (append, prune, cancel) has been written and published:
 * a second seed changes nothing, sends nothing to the attached clients, and runs behind them.
 */
async function afterQueuedChanges(): Promise<void> {
  await service.handle(new Recorder(), command("seedDockLayout", { layout: layoutOf() }));
}

describe("attaching", () => {
  it("gives a client the stored snapshot first, and only once", () => {
    const client = new Recorder();
    service.attach(client);
    service.attach(client);
    expect(client.sent).toEqual([{ kind: "snapshot", snapshot: { revision: 0, seeded: false, layout: layoutOf() } }]);
  });

  it("stops sending to a client that detached", async () => {
    const watcher = new Recorder();
    const actor = new Recorder();
    service.attach(watcher);
    service.attach(actor);
    await seedWith(actor, layoutOf(s("a")));
    service.detach(watcher);
    await service.handle(actor, command("createDockGroup", { groupId: "G" }));
    expect(watcher.snapshots().map((snapshot) => snapshot.revision)).toEqual([0, 1]);
    expect(actor.snapshots().at(-1)?.revision).toBe(2);
  });
});

describe("the seed", () => {
  it("is refused as a command before it, and the commands leave nothing behind", async () => {
    const client = new Recorder();
    service.attach(client);
    const create = command("createDockGroup", { groupId: "G" });
    await service.handle(client, create);
    expect(client.sent.at(-1)).toEqual({ kind: "error", commandId: create.id, code: "dockLayoutNotSeeded" });
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, layout: layoutOf() });
  });

  it("is taken once: the snapshot carrying its id comes first, then the ack, and a second offer changes nothing", async () => {
    const client = new Recorder();
    service.attach(client);
    const first = command("seedDockLayout", { layout: layoutOf(s("a"), g("G", ["b"])) });
    await service.handle(client, first);
    expect(client.sent.slice(1)).toEqual([
      { kind: "snapshot", snapshot: { revision: 1, seeded: true, layout: layoutOf(s("a"), g("G", ["b"])) }, commandId: first.id },
      { kind: "ack", commandId: first.id },
    ]);

    const second = command("seedDockLayout", { layout: layoutOf(s("other")) });
    await service.handle(client, second);
    expect(client.sent.slice(3)).toEqual([
      { kind: "snapshot", snapshot: { revision: 1, seeded: true, layout: layoutOf(s("a"), g("G", ["b"])) }, commandId: second.id },
      { kind: "ack", commandId: second.id },
    ]);
  });

  it("is followed by an append of every session the Host already knew when it came, oldest report first", async () => {
    report("x");
    report("a");
    report("y");
    const client = new Recorder();
    service.attach(client);
    await seedWith(client, layoutOf(s("a")));
    expect(client.shape()).toEqual(["a", "x", "y"]);
    expect(store.snapshot().layout).toEqual(layoutOf(s("a"), s("x"), s("y")));
  });

  it("does not let a session that appeared before the seed be overwritten by it", async () => {
    const client = new Recorder();
    service.attach(client);
    report("early");
    // Nothing is written before the seed: the Host cannot know what the app's copy holds.
    await Promise.resolve();
    expect(store.snapshot()).toEqual({ revision: 0, seeded: false, layout: layoutOf() });
    await seedWith(client, layoutOf(g("G", ["b"])));
    expect(client.shape()).toEqual(["G[b]", "early"]);
  });
});

describe("the seed's migration inputs", () => {
  it("expands every group when asked, and leaves them as they are otherwise", async () => {
    const collapsed: DockLayout = layoutOf({ kind: "group", group: { id: "G", name: "G", colorRaw: 6, memberSessionIDs: [], isCollapsed: true } });
    const asked = new Recorder();
    service.attach(asked);
    await service.handle(asked, command("seedDockLayout", { layout: collapsed, expandAllGroups: true }));
    expect(store.snapshot().layout).toEqual(layoutOf({ kind: "group", group: { id: "G", name: "G", colorRaw: 6, memberSessionIDs: [], isCollapsed: false } }));
  });

  it("replays the pre-grouping order onto an empty copy, newest first walked backwards, existing sessions only", async () => {
    report("a");
    report("b");
    report("c");
    const client = new Recorder();
    service.attach(client);
    // The legacy list is newest first: c is the newest and ends at the bottom. "ghost" does not exist.
    await service.handle(client, command("seedDockLayout", { layout: layoutOf(), legacyManualOrder: ["c", "ghost", "a", "b"] }));
    expect(client.shape()).toEqual(["b", "a", "c"]);
  });

  it("ignores the legacy order when the copy already has an arrangement", async () => {
    report("a");
    report("b");
    const client = new Recorder();
    service.attach(client);
    await service.handle(client, command("seedDockLayout", { layout: layoutOf(s("b")), legacyManualOrder: ["a", "b"] }));
    expect(client.shape()).toEqual(["b", "a"]);
  });

  it("appends the sessions of appendOrder in that order, then any other session it knows, in the order it saw them", async () => {
    report("seen-first");
    report("x");
    report("y");
    report("seen-last");
    const client = new Recorder();
    service.attach(client);
    await service.handle(client, command("seedDockLayout", { layout: layoutOf(s("x")), appendOrder: ["y", "ghost", "x", "seen-last"] }));
    expect(client.shape()).toEqual(["x", "y", "seen-last", "seen-first"]);
  });
});

describe("keeping up with the sessions the Host sees", () => {
  it("appends a session at the bottom the first time it is reported, once, and tells every client", async () => {
    const asker = new Recorder();
    const watcher = new Recorder();
    service.attach(asker);
    service.attach(watcher);
    await seedWith(asker, layoutOf(s("a")));
    report("b");
    report("b");
    await settled(() => expect(watcher.shape()).toEqual(["a", "b"]));
    expect(store.snapshot().revision).toBe(2);
    // The asker is not the origin of this change: no command id on it.
    expect(asker.sent.filter((item) => item.kind === "snapshot" && item.commandId === undefined && item.snapshot.revision === 2)).toHaveLength(1);
  });

  it("leaves a session in its group when it is reported again, and does not move it", async () => {
    const client = new Recorder();
    service.attach(client);
    await seedWith(client, layoutOf(s("a"), g("G", ["b"])));
    report("b");
    report("a");
    await afterQueuedChanges();
    expect(store.snapshot().layout).toEqual(layoutOf(s("a"), g("G", ["b"])));
    expect(store.snapshot().revision).toBe(1);
  });

  it("drops a session when a daemon acknowledges its deletion, and keeps its group, now empty", async () => {
    const client = new Recorder();
    service.attach(client);
    await seedWith(client, layoutOf(s("a"), g("G", ["b"])));
    service.noteSessionDeleted("b");
    service.noteSessionDeleted("a");
    await settled(() => expect(client.shape()).toEqual(["G[]"]));
  });

  describe("pruning on a complete view", () => {
    async function seededWith(layout: DockLayout, ...sessions: string[]): Promise<Recorder> {
      for (const sessionId of sessions) report(sessionId);
      const client = new Recorder();
      service.attach(client);
      await seedWith(client, layout);
      return client;
    }

    it("removes what no table holds, once the primary and every live child completed a bootstrap", async () => {
      const client = await seededWith(layoutOf(s("a"), s("gone"), g("G", ["b", "also-gone"])), "a", "b");
      children = [{ sessionId: "b", generation: 1, port: 2000 }];
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      // The child has not reported: the view is partial, so nothing goes.
      expect(client.shape()).toEqual(["a", "gone", "G[b,also-gone]"]);

      service.noteBootstrapCompleted(childDaemonId("b", 1), true);
      await settled(() => expect(client.shape()).toEqual(["a", "G[b]"]));
    });

    it("does not count a partial completion", async () => {
      const client = await seededWith(layoutOf(s("a"), s("gone")), "a");
      service.noteBootstrapCompleted(PRIMARY_DAEMON, false);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "gone"]);
    });

    it("waits while a lease is moving", async () => {
      const client = await seededWith(layoutOf(s("a"), s("moving")), "a");
      directory.pin("moving");
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "moving"]);

      directory.unpin("moving");
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await settled(() => expect(client.shape()).toEqual(["a"]));
    });

    it("does not treat a child that started after the view was complete as seen", async () => {
      const client = await seededWith(layoutOf(s("a"), s("gone")), "a");
      children = [{ sessionId: "x", generation: 1, port: 2000 }];
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "gone"]);
      // A respawned child is a new daemon: the old generation's completion does not stand for it.
      children = [{ sessionId: "x", generation: 2, port: 2001 }];
      service.noteBootstrapCompleted(childDaemonId("x", 1), true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "gone"]);
    });

    it("keeps an archived session where it is: it is still in the tables, so it is not gone", async () => {
      // The Host does not know a session is archived; that is the point. An archived session is reported like any other.
      const client = await seededWith(layoutOf(s("active"), s("archived-top"), g("G", ["archived-member"])), "active", "archived-top", "archived-member");
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["active", "archived-top", "G[archived-member]"]);
      expect(store.snapshot().revision).toBe(1);
    });

    it("waits for the lease returns of a restarted Host: sessions whose child died meanwhile are in no list yet", async () => {
      const client = await seededWith(layoutOf(s("a"), s("child-died-while-no-host-ran")), "a");
      restartReconciled = false;
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "child-died-while-no-host-ran"]);

      // The returns started: the primary reloaded the session and reports it, so the next view still holds it.
      restartReconciled = true;
      report("child-died-while-no-host-ran");
      service.reevaluate();
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "child-died-while-no-host-ran"]);
      // And a session that really is gone goes, once the Host is sure.
      service.noteSessionDeleted("a");
      await settled(() => expect(client.shape()).toEqual(["child-died-while-no-host-ran"]));
    });

    it("prunes after the returns started when nothing reports the session", async () => {
      const client = await seededWith(layoutOf(s("a"), s("gone")), "a");
      restartReconciled = false;
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await afterQueuedChanges();
      expect(client.shape()).toEqual(["a", "gone"]);
      restartReconciled = true;
      service.reevaluate();
      await settled(() => expect(client.shape()).toEqual(["a"]));
    });

    it("adds a session that exists but the layout lacks before it prunes, so an existing session is never left out", async () => {
      const client = await seededWith(layoutOf(s("a"), s("gone")), "a");
      // A write that failed or a seed that lacked it: the session is reported but the layout never got it.
      report("b");
      await Promise.resolve();
      await store.update((layout) => ({ entries: layout.entries.filter((entry) => !(entry.kind === "session" && entry.id === "b")) }));
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      await settled(() => expect(client.shape()).toEqual(["a", "b"]));
    });

    it("applies at the seed when the view was already complete", async () => {
      report("a");
      service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
      const client = new Recorder();
      service.attach(client);
      await seedWith(client, layoutOf(s("a"), s("stale")));
      expect(client.shape()).toEqual(["a"]);
    });
  });
});

describe("the commands", () => {
  async function seeded(layout: DockLayout, ...sessions: string[]): Promise<{ client: Recorder; watcher: Recorder }> {
    for (const sessionId of sessions) report(sessionId);
    const client = new Recorder();
    const watcher = new Recorder();
    service.attach(client);
    service.attach(watcher);
    await seedWith(client, layout);
    return { client, watcher };
  }

  async function run(client: Recorder, next: DockLayoutCommand): Promise<Sent[]> {
    const before = client.sent.length;
    await service.handle(client, next);
    return client.sent.slice(before);
  }

  it("creates a group at the bottom with trimmed name, deduplicated members taken from where they were, expanded", async () => {
    const { client, watcher } = await seeded(layoutOf(s("a"), g("G", ["b"]), s("c")));
    const sent = await run(client, command("createDockGroup", { groupId: "N", name: "  Reviews ", memberSessionIds: ["b", "a", "b"] }));
    expect(client.shape()).toEqual(["G[]", "c", "N[b,a]"]);
    expect(sent.map((item) => item.kind)).toEqual(["snapshot", "ack"]);
    expect(watcher.shape()).toEqual(["G[]", "c", "N[b,a]"]);
    const created = client.snapshots().at(-1)?.layout.entries.at(-1);
    expect(created).toMatchObject({ kind: "group", group: { name: "Reviews", isCollapsed: false } });
  });

  it("starts a new group in an accent no group uses yet, or in the colour the creator sent", async () => {
    const used = (colorRaw: number): DockEntry => ({ kind: "group", group: { id: `U${colorRaw}`, name: "U", colorRaw, memberSessionIDs: [], isCollapsed: false } });
    // Teal, amber, blue, pink, and purple are taken, so red is the only accent left.
    const { client } = await seeded(layoutOf(...[0, 1, 2, 3, 4].map(used)));
    await run(client, command("createDockGroup", { groupId: "N" }));
    expect(client.snapshots().at(-1)?.layout.entries.at(-1)).toMatchObject({ kind: "group", group: { id: "N", colorRaw: 5 } });
    await run(client, command("createDockGroup", { groupId: "P", colorRaw: 0 }));
    expect(client.snapshots().at(-1)?.layout.entries.at(-1)).toMatchObject({ kind: "group", group: { id: "P", colorRaw: 0 } });
  });

  it("refuses a group that exists, a member nobody knows, and answers with the command's id", async () => {
    const { client } = await seeded(layoutOf(g("G"), s("known")));
    const exists = command("createDockGroup", { groupId: "G" });
    expect(await run(client, exists)).toEqual([{ kind: "error", commandId: exists.id, code: "dockGroupExists" }]);
    const unknown = command("createDockGroup", { groupId: "N", memberSessionIds: ["known", "ghost"] });
    expect(await run(client, unknown)).toEqual([{ kind: "error", commandId: unknown.id, code: "dockSessionUnknown" }]);
    // All or nothing: the known member was not moved either.
    expect(store.snapshot().layout).toEqual(layoutOf(g("G"), s("known")));
    expect(await run(client, command("createDockGroup", { groupId: "N", memberSessionIds: ["known"] }))).toHaveLength(2);
  });

  it("renames, recolors, and sets the default collapse, and refuses a group that is not there", async () => {
    const { client } = await seeded(layoutOf(g("G")));
    await run(client, command("renameDockGroup", { groupId: "G", name: "  Work " }));
    await run(client, command("setDockGroupColor", { groupId: "G", colorRaw: 4 }));
    await run(client, command("setDockGroupCollapsedDefault", { groupId: "G", isCollapsed: true }));
    expect(store.snapshot().layout.entries[0]).toEqual({ kind: "group", group: { id: "G", name: "Work", colorRaw: 4, memberSessionIDs: [], isCollapsed: true } });
    for (const missing of [
      command("renameDockGroup", { groupId: "none", name: "x" }),
      command("setDockGroupColor", { groupId: "none", colorRaw: 1 }),
      command("setDockGroupCollapsedDefault", { groupId: "none", isCollapsed: true }),
      command("removeDockGroup", { groupId: "none" }),
      command("addDockGroupMembers", { groupId: "none", sessionIds: ["a"] }),
      command("moveDockGroup", { groupId: "none", placement: { kind: "end" } }),
      command("moveDockSession", { sessionId: "a", destination: { kind: "group", groupId: "none", placement: { kind: "end" } } }),
    ]) {
      expect(await run(client, missing)).toEqual([{ kind: "error", commandId: missing.id, code: "dockGroupNotFound" }]);
    }
  });

  it("removes a group by putting its members back at its slot, never out of the layout", async () => {
    const { client } = await seeded(layoutOf(s("a"), g("G", ["b", "c"]), g("H", ["d"])));
    await run(client, command("removeDockGroup", { groupId: "G" }));
    expect(client.shape()).toEqual(["a", "b", "c", "H[d]"]);
    await run(client, command("removeDockGroup", { groupId: "H" }));
    expect(client.shape()).toEqual(["a", "b", "c", "d"]);
  });

  it("adds sessions to a group in request order and takes them out to the bottom", async () => {
    const { client } = await seeded(layoutOf(s("a"), s("b"), g("G", ["c"]), s("d")));
    await run(client, command("addDockGroupMembers", { groupId: "G", sessionIds: ["d", "a"] }));
    expect(client.shape()).toEqual(["b", "G[c,d,a]"]);
    await run(client, command("removeDockGroupMembers", { sessionIds: ["c", "a"] }));
    expect(client.shape()).toEqual(["b", "G[d]", "c", "a"]);
    const top = command("removeDockGroupMembers", { sessionIds: ["b"] });
    expect(await run(client, top)).toEqual([{ kind: "error", commandId: top.id, code: "dockSessionNotInGroup" }]);
  });

  it("lands a moved session next to the neighbour it names, even when the layout changed since the client looked", async () => {
    const { client } = await seeded(layoutOf(s("a"), s("b"), s("c"), g("G", ["m", "n"])));
    // The client computed this against "a, b, c, G"; another change removed "b" first.
    await run(client, command("removeDockGroup", { groupId: "G" }));
    await run(client, command("moveDockSession", { sessionId: "a", destination: { kind: "topLevel", placement: { kind: "after", anchorId: "c" } } }));
    expect(client.shape()).toEqual(["b", "c", "a", "m", "n"]);
    await run(client, command("createDockGroup", { groupId: "G2", memberSessionIds: ["m", "n"] }));
    await run(client, command("moveDockSession", { sessionId: "b", destination: { kind: "group", groupId: "G2", placement: { kind: "before", anchorId: "n" } } }));
    expect(client.shape()).toEqual(["c", "a", "G2[m,b,n]"]);
    // An anchor that is gone means the end of that container.
    await run(client, command("moveDockSession", { sessionId: "c", destination: { kind: "topLevel", placement: { kind: "before", anchorId: "vanished" } } }));
    expect(client.shape()).toEqual(["a", "G2[m,b,n]", "c"]);
  });

  it("moves a group before or after a top-level neighbour", async () => {
    const { client } = await seeded(layoutOf(s("a"), g("G"), s("b"), g("H")));
    await run(client, command("moveDockGroup", { groupId: "H", placement: { kind: "before", anchorId: "a" } }));
    expect(client.shape()).toEqual(["H[]", "a", "G[]", "b"]);
    await run(client, command("moveDockGroup", { groupId: "G", placement: { kind: "end" } }));
    expect(client.shape()).toEqual(["H[]", "a", "b", "G[]"]);
  });

  it("answers a command that changes nothing without a new revision", async () => {
    const { client, watcher } = await seeded(layoutOf(s("a"), g("G")));
    const sent = await run(client, command("moveDockGroup", { groupId: "G", placement: { kind: "end" } }));
    expect(sent.map((item) => item.kind)).toEqual(["snapshot", "ack"]);
    expect(store.snapshot().revision).toBe(1);
    // Nobody else is told about a change that did not happen.
    expect(watcher.snapshots().map((snapshot) => snapshot.revision)).toEqual([0, 1]);
  });

  it("applies commands from two clients in arrival order and gives each its own echo", async () => {
    const { client, watcher } = await seeded(layoutOf(s("a"), s("b")));
    const first = command("createDockGroup", { groupId: "G1", memberSessionIds: ["a"] });
    const second = command("createDockGroup", { groupId: "G2", memberSessionIds: ["b"] });
    await Promise.all([service.handle(client, first), service.handle(watcher, second)]);
    expect(store.snapshot().layout.entries.map((entry) => (entry.kind === "group" ? entry.group.id : entry.id))).toEqual(["G1", "G2"]);
    expect(client.sent.filter((item) => item.kind === "snapshot" && item.commandId === first.id)).toHaveLength(1);
    expect(watcher.sent.filter((item) => item.kind === "snapshot" && item.commandId === second.id)).toHaveLength(1);
    // Revisions never go backwards for anyone.
    for (const recorder of [client, watcher]) {
      const revisions = recorder.snapshots().map((snapshot) => snapshot.revision);
      expect(revisions).toEqual([...revisions].sort((x, y) => x - y));
    }
  });

  it("reports a write that failed, and keeps the layout it had", async () => {
    const { client } = await seeded(layoutOf(s("a")));
    // The directory the file lives in becomes a file: the next write cannot be made.
    const broken = new DockLayoutStore(path.join(root, "blocked", "Host", "dock-layout.json"));
    await writeFile(path.join(root, "blocked"), "not a directory");
    const brokenService = new DockLayoutService({ store: broken, directory, topology: { liveChildren: () => [] } });
    const offered = command("seedDockLayout", { layout: layoutOf(s("z")) });
    const failing = new Recorder();
    brokenService.attach(failing);
    await brokenService.handle(failing, offered);
    expect(failing.sent.at(-1)).toEqual({ kind: "error", commandId: offered.id, code: "dockLayoutWriteFailed" });
    expect(broken.snapshot()).toEqual({ revision: 0, seeded: false, layout: layoutOf() });
    // The working service is unaffected.
    expect(client.shape()).toEqual(["a"]);
  });
});

/** A layout handed over by the app, with two clients attached: the one that asked and one that only watches. */
async function seeded(layout: DockLayout, ...sessions: string[]): Promise<{ client: Recorder; watcher: Recorder }> {
  for (const sessionId of sessions) report(sessionId);
  const client = new Recorder();
  const watcher = new Recorder();
  service.attach(client);
  service.attach(watcher);
  await seedWith(client, layout);
  return { client, watcher };
}

describe("the CLI's group commands", () => {
  const refused = async (promise: Promise<unknown>, message: string): Promise<void> => {
    await expect(promise).rejects.toThrow(message);
  };
  const noArchive = async (): Promise<void> => { throw new Error("no member should be archived"); };

  async function withGroups(layout: DockLayout, sessions: string[]): Promise<Recorder> {
    const { client } = await seeded(layout);
    for (const id of sessions) report(id);
    await settled(() => expect(directory.presentSessionIds().length).toBe(sessions.length));
    return client;
  }

  it("lists the groups as the CLI reads them: id, name, color, members, collapsed, top to bottom", async () => {
    await withGroups(layoutOf(s("a"), g("G1", ["b"]), g("G2")), ["a", "b"]);

    expect(service.cliGroups()).toEqual([
      { id: "G1", name: "G1", color: 6, memberSessionIds: ["b"], collapsed: false },
      { id: "G2", name: "G2", color: 6, memberSessionIds: [], collapsed: false },
    ]);
  });

  it("creates a group with a trimmed name and known members, and tells the other clients", async () => {
    const client = await withGroups(layoutOf(s("a"), s("b")), ["a", "b"]);

    const groups = await service.manageGroups({ groupAction: "create", name: "  Research  ", sessionIds: ["b", "a"] }, noArchive);

    expect(groups).toMatchObject([{ name: "Research", memberSessionIds: ["b", "a"] }]);
    expect(groups[0]!.color).not.toBe(6);
    expect(client.shape()).toEqual([`${groups[0]!.id}[b,a]`]);
  });

  // parity: P22-023
  it("refuses with the texts the CLI printed before the Host answered", async () => {
    await withGroups(layoutOf(s("a"), g("G", ["b"])), ["a", "b"]);

    await refused(service.manageGroups({ groupAction: "create", name: "   " }, noArchive), "A non-empty Pickle group name is required.");
    await refused(service.manageGroups({ groupAction: "create", name: "X", sessionIds: ["a", "missing"] }, noArchive), "Pickle session not found: missing");
    await refused(service.manageGroups({ groupAction: "addMembers", groupId: "  ", sessionIds: ["a"] }, noArchive), "An exact Pickle group ID is required.");
    await refused(service.manageGroups({ groupAction: "addMembers", groupId: "nope", sessionIds: ["a"] }, noArchive), "Pickle group not found: nope");
    await refused(service.manageGroups({ groupAction: "addMembers", groupId: "G", sessionIds: [] }, noArchive), "At least one Pickle session ID is required.");
    await refused(service.manageGroups({ groupAction: "removeMembers", groupId: "G", sessionIds: [] }, noArchive), "At least one Pickle session ID is required.");
    await refused(service.manageGroups({ groupAction: "removeMembers", groupId: "G", sessionIds: ["a"] }, noArchive), "Pickle session a is not a member of group G.");
    // Nothing was changed by any of them.
    expect(store.snapshot().layout).toEqual(layoutOf(s("a"), g("G", ["b"])));
  });

  it("adds members to the end of the group, takes them out to the bottom, and removes a group while keeping its members at its slot", async () => {
    await withGroups(layoutOf(s("a"), g("G", ["b"]), s("c")), ["a", "b", "c"]);

    await service.manageGroups({ groupAction: "addMembers", groupId: "G", sessionIds: ["a", "c"] }, noArchive);
    expect(shapeOf(store.snapshot().layout)).toEqual(["G[b,a,c]"]);
    await service.manageGroups({ groupAction: "removeMembers", groupId: "G", sessionIds: ["a", "b"] }, noArchive);
    expect(shapeOf(store.snapshot().layout)).toEqual(["G[c]", "a", "b"]);
    await service.manageGroups({ groupAction: "removeGroup", groupId: "G" }, noArchive);
    expect(shapeOf(store.snapshot().layout)).toEqual(["c", "a", "b"]);
  });

  it("archives every member through its owner before it removes the group, and keeps the group when one member cannot be archived", async () => {
    await withGroups(layoutOf(g("G", ["a", "b", "c"])), ["a", "b", "c"]);
    const archived: Array<[string, string | undefined]> = [];

    await expect(service.manageGroups({ groupAction: "archiveGroup", groupId: "G", archiveMode: "stopThenArchive" }, async (id, mode) => {
      if (id === "b") throw new Error("archive_mode_required (continue | stopThenArchive)");
      archived.push([id, mode]);
    })).rejects.toThrow("archive_mode_required");

    // The members archived so far stay archived, and the group stays until every member has settled.
    expect(archived).toEqual([["a", "stopThenArchive"]]);
    expect(shapeOf(store.snapshot().layout)).toEqual(["G[a,b,c]"]);

    await service.manageGroups({ groupAction: "archiveGroup", groupId: "G" }, async (id, mode) => { archived.push([id, mode]); });
    expect(archived.slice(1)).toEqual([["a", undefined], ["b", undefined], ["c", undefined]]);
    // The archived members keep the group's former slot at the top level.
    expect(shapeOf(store.snapshot().layout)).toEqual(["a", "b", "c"]);
  });

  // parity: P22-023
  it("cannot change a dock the app has not handed over yet", async () => {
    report("a");

    await refused(service.manageGroups({ groupAction: "create", name: "X", sessionIds: ["a"] }, noArchive), "The Pickle dock cannot be changed right now. Try again in a moment.");
    expect(store.snapshot().seeded).toBe(false);
  });
});

describe("placing a new Pickle in a group before it exists", () => {
  it("puts it at the top of the group with that exact id, publishes the layout, and leaves the later first frame nothing to do", async () => {
    const { client } = await seeded(layoutOf(s("a"), g("G", ["b"])));
    const watcher = new Recorder();
    service.attach(watcher);

    await service.placeNewSession("new", { groupId: "G" });

    expect(watcher.shape()).toEqual(["a", "G[new,b]"]);
    expect(client.shape()).toEqual(["a", "G[new,b]"]);
    const revision = store.snapshot().revision;
    report("new");
    await afterQueuedChanges();
    expect(store.snapshot().layout).toEqual(layoutOf(s("a"), g("G", ["new", "b"])));
    expect(store.snapshot().revision).toBe(revision);
  });

  it("finds a group by name, trimmed and ignoring case, the first one when names repeat, and creates one when none has the name", async () => {
    const { client } = await seeded(layoutOf(g("G1", []), g("G2", [])));
    await service.placeNewSession("x", { groupName: "  g1  " });
    expect(client.shape()).toEqual(["G1[x]", "G2[]"]);
    await service.placeNewSession("y", { groupName: "Fresh" });
    await service.placeNewSession("z", { groupName: "fresh" });

    const fresh = store.snapshot().layout.entries.flatMap((entry) => (entry.kind === "group" && entry.group.name === "Fresh" ? [entry.group] : []));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.memberSessionIDs).toEqual(["z", "y"]);
  });

  it("leaves a Pickle for a group that was removed meanwhile at the bottom, and recreates nothing", async () => {
    const { client } = await seeded(layoutOf(s("a")));

    await service.placeNewSession("new", { groupId: "deleted-group" });
    expect(client.shape()).toEqual(["a"]);
    report("new");
    await settled(() => expect(client.shape()).toEqual(["a", "new"]));
  });

  it("does nothing before the app handed its layout over, and never moves a session that exists", async () => {
    await service.placeNewSession("early", { groupName: "Research" });
    expect(store.snapshot().layout).toEqual(layoutOf());

    const { client } = await seeded(layoutOf(s("a"), g("G", [])));
    report("a");
    await service.placeNewSession("a", { groupId: "G" });
    expect(client.shape()).toEqual(["a", "G[]"]);
  });

  it("keeps the Pickle in the layout through a complete view that does not list it yet, and takes it out again, with a group only it made, when its creation fails", async () => {
    const { client } = await seeded(layoutOf(s("a")));
    report("a");
    await service.placeNewSession("new", { groupName: "Fresh" });
    expect(client.shape()[1]).toMatch(/^[^[]+\[new\]$/);

    // A complete view (every live daemon has completed a bootstrap) that does not list `new` must not prune it.
    service.noteBootstrapCompleted(PRIMARY_DAEMON, true);
    await afterQueuedChanges();
    expect(client.shape()[1]).toMatch(/\[new\]$/);

    service.cancelNewSessionPlacement("new");
    await settled(() => expect(client.shape()).toEqual(["a"]));
  });

  it("keeps a group the user had when a creation into it fails", async () => {
    const { client } = await seeded(layoutOf(g("G", ["b"])));
    report("b");
    await service.placeNewSession("new", { groupId: "G" });
    expect(client.shape()).toEqual(["G[new,b]"]);

    service.cancelNewSessionPlacement("new");

    await settled(() => expect(client.shape()).toEqual(["G[b]"]));
  });
});
