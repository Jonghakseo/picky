/**
 * The dock groups through the Host's session endpoint (docs/multi-platform-plan.md 6.7, step 2f, F9): `picky pickle-group-*` is
 * answered from the layout the Host keeps, a member archive goes to the daemon that holds the member, and a Pickle created into a
 * group is in it, in every client's layout, before any frame of the session exists.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, snapshotFrame, type FakeDaemon } from "./__tests__/session-testkit.js";
import { DockLayoutStore, dockLayoutPath } from "./dock-layout-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";

let root: string;
let store: DockLayoutStore;
let topology: FakeTopology;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let nextPort = 2000;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-dock-groups-"));
  store = new DockLayoutStore(dockLayoutPath(root));
  await store.ready;
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  nextPort = 2000;
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), dockLayoutStore: store, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function connect(): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

function child(sessionId: string): FakeDaemon {
  const daemon = network.addDaemon(nextPort++);
  topology.readyChild(sessionId, 1, daemon.port);
  endpoint.topologyChanged();
  return daemon;
}

const register = (id: string) => ({ id, protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout"], profile: "desktop" });
const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL, type, ...fields });
const shapeOf = (client: FakeClient): string[] => {
  const layout = (client.framesOfType("dockLayoutSnapshot").at(-1)?.layout ?? { entries: [] }) as { entries: Array<{ kind: string; id?: string; group?: { id: string; memberSessionIDs: string[] } }> };
  return layout.entries.map((entry) => (entry.kind === "session" ? String(entry.id) : `${entry.group?.id}[${entry.group?.memberSessionIDs.join(",")}]`));
};

/** A desktop client that seeded the layout, with the sessions the daemons report already in the Host's table. */
async function seededClient(entries: object[], reports: Array<{ daemon: FakeDaemon; session: string }>): Promise<{ client: FakeClient; send: (frame: object) => void }> {
  const app = connect();
  app.send(register("X"));
  await network.quiesce();
  for (const [index, report] of reports.entries()) report.daemon.current.emit(snapshotFrame(report.session, { epoch: `e-${report.session}`, revision: index + 1 }));
  await network.quiesce();
  app.send(command("seed-1", "seedDockLayout", { layout: { entries } }));
  await expectLater(() => expect(app.client.framesOfType("ack").some((frame) => frame.commandId === "seed-1")).toBe(true));
  return app;
}

async function expectLater(check: () => void): Promise<void> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

const group = (id: string, members: string[]) => ({ kind: "group", group: { id, name: id, colorRaw: 6, memberSessionIDs: members, isCollapsed: false } });

describe("listDockGroups and manageDockGroups", () => {
  it("answers a client that registered nothing from the layout, with the snapshot first and the ack after, and forwards nothing", async () => {
    await seededClient([group("G", ["a"])], [{ daemon: primary, session: "a" }]);
    const cli = connect();
    await network.quiesce();

    cli.send(command("l1", "listDockGroups"));
    await expectLater(() => expect(cli.client.framesOfType("ack")).toHaveLength(1));

    expect(cli.client.framesOfType("dockGroupsSnapshot")).toMatchObject([{ groups: [{ id: "G", name: "G", color: 6, memberSessionIds: ["a"], collapsed: false }] }]);
    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "dockGroupsSnapshot" || type === "ack")).toEqual(["dockGroupsSnapshot", "ack"]);
    expect(primary.current.frames.filter((frame) => frame.type === "listDockGroups")).toEqual([]);
  });

  it("changes the layout for the CLI and tells every client that keeps the dock, the CLI getting only its own answer", async () => {
    const app = await seededClient([{ kind: "session", id: "a" }, { kind: "session", id: "b" }], [{ daemon: primary, session: "a" }, { daemon: primary, session: "b" }]);
    const cli = connect();
    await network.quiesce();

    cli.send(command("m1", "manageDockGroups", { groupAction: "create", name: "Research", sessionIds: ["b", "a"] }));
    await expectLater(() => expect(cli.client.framesOfType("dockGroupsSnapshot")).toHaveLength(1));

    const created = (cli.client.framesOfType("dockGroupsSnapshot")[0]!.groups as Array<{ id: string; name: string; memberSessionIds: string[] }>)[0]!;
    expect(created).toMatchObject({ name: "Research", memberSessionIds: ["b", "a"] });
    await expectLater(() => expect(shapeOf(app.client)).toEqual([`${created.id}[b,a]`]));
    expect(cli.client.framesOfType("dockLayoutSnapshot")).toEqual([]);
  });

  it("answers a refusal with the CLI's text and the command's id, and leaves the layout alone", async () => {
    await seededClient([group("G", ["a"])], [{ daemon: primary, session: "a" }]);
    const cli = connect();
    await network.quiesce();

    cli.send(command("m1", "manageDockGroups", { groupAction: "addMembers", groupId: "nope", sessionIds: ["a"] }));
    await expectLater(() => expect(cli.client.framesOfType("error")).toHaveLength(1));

    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "m1", message: "Pickle group not found: nope" });
    expect(cli.client.framesOfType("dockGroupsSnapshot")).toEqual([]);
  });

  it("archives each member through the daemon that holds it, with the archive mode, and removes the group once all settled", async () => {
    const kid = child("c1");
    const app = await seededClient([group("G", ["a", "c1"])], [{ daemon: primary, session: "a" }, { daemon: kid, session: "c1" }]);
    for (const daemon of [primary, kid]) {
      daemon.onReceive = (connection, frame) => {
        if (frame.type !== "setPickleArchived") return;
        connection.emit({ type: "pickleSessionUpdated", commandId: frame.id, session: { id: frame.sessionId, archived: true } });
        connection.emit({ type: "ack", commandId: frame.id });
      };
    }
    const cli = connect();
    await network.quiesce();

    cli.send(command("m1", "manageDockGroups", { groupAction: "archiveGroup", groupId: "G", archiveMode: "stopThenArchive" }));
    await expectLater(() => expect(cli.client.framesOfType("ack").some((frame) => frame.commandId === "m1")).toBe(true));

    expect(primary.current.frames.filter((frame) => frame.type === "setPickleArchived")).toMatchObject([{ sessionId: "a", archived: true, archiveMode: "stopThenArchive" }]);
    expect(kid.current.frames.filter((frame) => frame.type === "setPickleArchived")).toMatchObject([{ sessionId: "c1", archived: true, archiveMode: "stopThenArchive" }]);
    // The Host's own requests never reach the client.
    expect(cli.client.frames.filter((frame) => frame.type === "pickleSessionUpdated")).toEqual([]);
    await expectLater(() => expect(shapeOf(app.client)).toEqual(["a", "c1"]));
  });

  it("keeps the group and tells the CLI why when a member's owner refuses", async () => {
    const app = await seededClient([group("G", ["a", "b"])], [{ daemon: primary, session: "a" }, { daemon: primary, session: "b" }]);
    primary.onReceive = (connection, frame) => {
      if (frame.type !== "setPickleArchived") return;
      if (frame.sessionId === "b") connection.emit({ type: "error", code: "bad_message", message: "archive_mode_required (continue | stopThenArchive)", commandId: frame.id });
      else {
        connection.emit({ type: "pickleSessionUpdated", commandId: frame.id, session: { id: frame.sessionId, archived: true } });
        connection.emit({ type: "ack", commandId: frame.id });
      }
    };
    const cli = connect();
    await network.quiesce();

    cli.send(command("m1", "manageDockGroups", { groupAction: "archiveGroup", groupId: "G" }));
    await expectLater(() => expect(cli.client.framesOfType("error")).toHaveLength(1));

    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "m1", message: "archive_mode_required (continue | stopThenArchive)" });
    expect(shapeOf(app.client)).toEqual(["G[a,b]"]);
  });
});

describe("a Pickle created into a dock group", () => {
  const creation = (id: string, sessionId: string, fields: object = {}) => command(id, "createEmptyPickleSession", { sessionId, context: { id: `context-${id}`, source: "system", capturedAt: "2026-10-22T00:00:00.000Z", screenshots: [], warnings: [] }, ...fields });

  it("is in the group in the layout every client has before the child is asked, and before the session's first frame", async () => {
    const app = await seededClient([{ kind: "session", id: "a" }, group("G", ["b"])], [{ daemon: primary, session: "a" }, { daemon: primary, session: "b" }]);
    const watcher = connect();
    watcher.send(register("W"));
    await network.quiesce();
    const kid = network.addDaemon(nextPort++);
    topology.startChild("new", 1, kid.port);

    app.send(creation("c1", "new", { dockGroupId: "G" }));
    await network.quiesce();
    await expectLater(() => expect(shapeOf(watcher.client)).toEqual(["a", "G[new,b]"]));

    // The child is still starting: the command waits for it, and the layout already shows the Pickle in its group.
    expect(kid.connections.flatMap((connection) => connection.frames).filter((frame) => frame.type === "createEmptyPickleSession")).toEqual([]);
    topology.readyChild("new", 1, kid.port);
    endpoint.topologyChanged();
    await network.quiesce();
    await expectLater(() => expect(kid.connections.flatMap((connection) => connection.frames).filter((frame) => frame.type === "createEmptyPickleSession")).toHaveLength(1));
    // The child's frames come late, long after the layout was written.
    for (const connection of kid.open) connection.emit(snapshotFrame("new", { epoch: "c-e1", revision: 1 }));
    await network.quiesce();

    for (const client of [app.client, watcher.client]) {
      const layoutWithIt = client.frames.findIndex((frame) => frame.type === "dockLayoutSnapshot" && JSON.stringify(frame.layout).includes('"new"'));
      expect(layoutWithIt).toBeGreaterThan(-1);
      expect(client.frames.findIndex((frame) => frame.type === "sessionProjectionSnapshot" && frame.sessionId === "new")).toBeGreaterThan(layoutWithIt);
    }
    // The first frame finds nothing to append.
    expect(shapeOf(app.client)).toEqual(["a", "G[new,b]"]);
  });

  it("is taken back out of the group when the child rejects the creation", async () => {
    const app = await seededClient([group("G", ["b"])], [{ daemon: primary, session: "b" }]);
    const kid = network.addDaemon(nextPort++);
    kid.onReceive = (connection, frame) => {
      if (frame.type === "createEmptyPickleSession") connection.emit({ type: "error", code: "bad_message", message: "cannot create", commandId: frame.id });
    };
    topology.readyChild("new", 1, kid.port);
    endpoint.topologyChanged();

    app.send(creation("c1", "new", { dockGroupId: "G" }));

    await expectLater(() => expect(app.client.framesOfType("error").some((frame) => frame.commandId === "c1")).toBe(true));
    await expectLater(() => expect(shapeOf(app.client)).toEqual(["G[b]"]));
    expect(topology.failedCreations).toEqual(["new"]);
  });

  it("goes to the bottom, in no group, when the group the client names is not there any more", async () => {
    const app = await seededClient([{ kind: "session", id: "a" }], [{ daemon: primary, session: "a" }]);
    const kid = child("new");

    app.send(creation("c1", "new", { dockGroupId: "removed-group" }));
    await network.quiesce();
    kid.current.emit(snapshotFrame("new", { epoch: "c-e1", revision: 1 }));

    await expectLater(() => expect(shapeOf(app.client)).toEqual(["a", "new"]));
  });

  it("is sent to the child unchanged and placed nowhere when the command names no group", async () => {
    const app = await seededClient([group("G", [])], []);
    const kid = child("new");

    app.send(creation("c1", "new"));
    await network.quiesce();

    expect(kid.current.frames.filter((frame) => frame.type === "createEmptyPickleSession")).toHaveLength(1);
    expect(shapeOf(app.client)).toEqual(["G[]"]);
  });
});
