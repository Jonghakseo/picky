/**
 * What the Host composes for the CLI instead of forwarding it: the list of every Pickle (each daemon answers for what it
 * holds, the Host merges), and `whoami`'s dock group (the caller's daemon describes it, the layout is the Host's).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { DockLayoutStore, dockLayoutPath } from "./dock-layout-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import type { RelayTiming } from "./session-relay.js";

let topology: FakeTopology;
let network: FakeNetwork;
let primary: FakeDaemon;
let directory: SessionDirectory;
let endpoint: SessionEndpoint;
let root: string;
let store: DockLayoutStore;
let nextPort = 2000;

function build(timing: Partial<RelayTiming> = {}): void {
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory, dockLayoutStore: store, timing: { backoff: { initialMs: 1, maxMs: 4 }, ...timing } });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-compose-"));
  store = new DockLayoutStore(dockLayoutPath(root));
  await store.ready;
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  directory = new SessionDirectory("host-test");
  nextPort = 2000;
  build();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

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

const session = (id: string, updatedAt: string, extra: object = {}) => ({ id, title: id, status: "completed", updatedAt, createdAt: updatedAt, messages: [], logs: [], ...extra });

/** A daemon that answers the Host's `listOwnedSessions` with the sessions it holds, the way a real daemon does: the event, then the ack. */
function answersLists(daemon: FakeDaemon, sessions: () => object[]): { asked: () => number } {
  let asked = 0;
  daemon.onReceive = (connection: FakeConnection, frame) => {
    if (frame.type !== "listOwnedSessions") return;
    asked += 1;
    connection.emit({ type: "pickleSessionsSnapshot", commandId: frame.id, sessions: sessions() });
    connection.emit({ type: "ack", commandId: frame.id });
  };
  return { asked: () => asked };
}

const listCommand = (id: string) => ({ id, protocolVersion: "x", type: "listPickles" });

describe("listPickles", () => {
  it("asks every live daemon once, merges what they hold with the newest activity first, and answers with the client's id", async () => {
    const kid = child("c1");
    const fromPrimary = answersLists(primary, () => [session("s-old", "2026-05-01T00:00:00.000Z"), session("s-new", "2026-05-03T00:00:00.000Z", { archived: true })]);
    const fromChild = answersLists(kid, () => [session("c1", "2026-05-02T00:00:00.000Z")]);
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));
    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));

    expect(client.framesOfType("pickleSessionsSnapshot")[0]).toMatchObject({ commandId: "l1" });
    expect((client.framesOfType("pickleSessionsSnapshot")[0]!.sessions as Array<{ id: string }>).map((entry) => entry.id)).toEqual(["s-new", "c1", "s-old"]);
    expect(fromPrimary.asked()).toBe(1);
    expect(fromChild.asked()).toBe(1);
    await network.quiesce();
    // Only the client's own ack: the daemons' acks for the Host's requests are the Host's.
    expect(client.framesOfType("ack")).toMatchObject([{ commandId: "l1" }]);
    // Never forwarded as the client's command.
    expect(primary.current.frames.filter((frame) => frame.id === "l1")).toEqual([]);
  });

  it("leaves out a session that another daemon holds now, rather than listing an older copy of it", async () => {
    // `s1` is the primary's; the child reports an older copy of it after its own session (a lease that moved back).
    const kid = child("c1");
    answersLists(primary, () => [session("s1", "2026-05-02T00:00:00.000Z", { title: "the primary's" })]);
    answersLists(kid, () => [session("c1", "2026-05-01T00:00:00.000Z"), session("s1", "2026-05-03T00:00:00.000Z", { title: "stale copy" })]);
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));
    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));

    expect(client.framesOfType("pickleSessionsSnapshot")[0]!.sessions).toMatchObject([{ id: "s1", title: "the primary's" }, { id: "c1" }]);
  });

  it("waits while a session's lease is changing hands, then answers with the session in the daemon that holds it", async () => {
    answersLists(primary, () => [session("s1", "2026-05-01T00:00:00.000Z")]);
    const { client, send } = connect();
    await network.quiesce();
    directory.pin("c1");

    send(listCommand("l1"));
    await network.quiesce();
    await new Promise((done) => setTimeout(done, 120));
    // c1 is in no daemon's answer: a list now would be short by it.
    expect(client.framesOfType("pickleSessionsSnapshot")).toEqual([]);

    directory.unpin("c1");
    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));
    expect(client.framesOfType("pickleSessionsSnapshot")[0]!.sessions).toMatchObject([{ id: "s1" }]);
  });

  it("does not wait for a pin on a session a daemon's answer already holds: the pin lifts on a frame only a projection client relays", async () => {
    answersLists(primary, () => [session("c1", "2026-05-01T00:00:00.000Z")]);
    const { client, send } = connect();
    await network.quiesce();
    directory.pin("c1");

    send(listCommand("l1"));

    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));
    expect(client.framesOfType("pickleSessionsSnapshot")[0]!.sessions).toMatchObject([{ id: "c1" }]);
  });

  it("asks again when a handover began and ended while it was asking, instead of answering with a list that may miss that session", async () => {
    let first = true;
    primary.onReceive = (connection, frame) => {
      if (frame.type !== "listOwnedSessions") return;
      // The first answer misses a session whose lease moved while it was being asked; the Host must not serve it.
      const sessions = first ? [] : [session("c1", "2026-05-01T00:00:00.000Z")];
      if (first) { directory.pin("c1"); directory.unpin("c1"); }
      first = false;
      connection.emit({ type: "pickleSessionsSnapshot", commandId: frame.id, sessions });
      connection.emit({ type: "ack", commandId: frame.id });
    };
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));

    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));
    expect(client.framesOfType("pickleSessionsSnapshot")[0]!.sessions).toMatchObject([{ id: "c1" }]);
  });

  it("waits for the restart reconciliation of a Host that came back within an app run", async () => {
    topology.reconciled = false;
    answersLists(primary, () => [session("s1", "2026-05-01T00:00:00.000Z")]);
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));
    await new Promise((done) => setTimeout(done, 120));
    expect(client.framesOfType("pickleSessionsSnapshot")).toEqual([]);

    topology.reconciled = true;
    await vi.waitFor(() => expect(client.framesOfType("pickleSessionsSnapshot")).toHaveLength(1));
  });

  it("fails with a retryable error when the view does not settle in time, rather than answering a short list", async () => {
    build({ listConsistencyMs: 200, listRetryMs: 20 });
    answersLists(primary, () => [session("s1", "2026-05-01T00:00:00.000Z")]);
    directory.pin("c1");
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));
    await vi.waitFor(() => expect(client.framesOfType("error")).toHaveLength(1), { timeout: 3_000 });

    expect(client.framesOfType("error")[0]).toMatchObject({ code: "pickleListUnavailable", commandId: "l1", message: expect.stringContaining("Try again") });
    expect(client.framesOfType("pickleSessionsSnapshot")).toEqual([]);
  });

  it("fails when a daemon refuses the request, and says why", async () => {
    build({ listConsistencyMs: 200, listRetryMs: 20 });
    primary.onReceive = (connection, frame) => {
      if (frame.type === "listOwnedSessions") connection.emit({ type: "error", code: "x", message: "the primary is busy", commandId: frame.id });
    };
    const { client, send } = connect();
    await network.quiesce();

    send(listCommand("l1"));
    await vi.waitFor(() => expect(client.framesOfType("error")).toHaveLength(1), { timeout: 3_000 });

    expect(client.framesOfType("error")[0]).toMatchObject({ code: "pickleListUnavailable", message: expect.stringContaining("the primary is busy") });
  });

  it("rejects a client's own listOwnedSessions: only the Host asks the daemons that", async () => {
    const { client, send } = connect();
    await network.quiesce();

    send({ id: "x1", protocolVersion: "x", type: "listOwnedSessions" });
    await network.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ code: "hostOnlyCommand", commandId: "x1" }]);
    expect(primary.current.frames.filter((frame) => frame.type === "listOwnedSessions")).toEqual([]);
  });
});

describe("whoami", () => {
  const callerContext = (sessionId: string) => ({ bindingId: "b", sessionId, piSessionId: "p", generation: 0 });
  const whoami = (id: string, sessionId: string) => ({ id, protocolVersion: "x", type: "whoami", callerContext: callerContext(sessionId) });
  const identity = (commandId: string, id: string, kind = "pickle") => ({ type: "cliIdentity", commandId, identity: { schemaVersion: 1, kind, id, name: id, status: "idle", cwd: "/tmp", createdAt: null, group: null } });

  async function layoutWith(groups: Array<{ id: string; name: string; members: string[] }>): Promise<void> {
    await store.seed({
      entries: groups.map((group) => ({ kind: "group" as const, group: { id: group.id, name: group.name, colorRaw: 0, memberSessionIDs: group.members, isCollapsed: false } })),
    });
  }

  it("goes to the daemon that holds the caller and comes back with the group from the Host's layout", async () => {
    const kid = child("c1");
    await layoutWith([{ id: "g1", name: "Research", members: ["c1"] }]);
    const { client, send } = connect();
    await network.quiesce();

    send(whoami("w1", "c1"));
    await network.quiesce();
    expect(primary.current.frames.filter((frame) => frame.type === "whoami")).toEqual([]);
    expect(kid.current.frames.filter((frame) => frame.type === "whoami")).toHaveLength(1);
    kid.current.emit(identity("w1", "c1"));
    kid.current.emit({ type: "ack", commandId: "w1" });
    await network.quiesce();

    expect(client.framesOfType("cliIdentity")).toMatchObject([{ commandId: "w1", identity: { id: "c1", group: { id: "g1", name: "Research" } } }]);
  });

  it("reports no group for a Pickle that is in none, and for the main agent whatever the layout says", async () => {
    await layoutWith([{ id: "g1", name: "Research", members: ["picky", "other"] }]);
    const { client, send } = connect();
    await network.quiesce();

    send(whoami("w1", "picky"));
    await network.quiesce();
    primary.current.emit(identity("w1", "picky", "picky"));
    send(whoami("w2", "s2"));
    await network.quiesce();
    primary.current.emit(identity("w2", "s2"));
    await network.quiesce();

    const identities = client.framesOfType("cliIdentity") as Array<{ commandId: string; identity: { group: unknown } }>;
    expect(identities.map((frame) => [frame.commandId, frame.identity.group])).toEqual([["w1", null], ["w2", null]]);
  });

  it("keeps a caller in more than one group an error", async () => {
    await layoutWith([{ id: "g1", name: "A", members: ["s1"] }, { id: "g2", name: "B", members: ["s1"] }]);
    const { client, send } = connect();
    await network.quiesce();

    send(whoami("w1", "s1"));
    await network.quiesce();
    primary.current.emit(identity("w1", "s1"));
    await network.quiesce();

    expect(client.framesOfType("cliIdentity")).toEqual([]);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "w1", message: "Pickle group membership is ambiguous" }]);
  });

  it("passes the daemon's refusal through as it is", async () => {
    const { client, send } = connect();
    await network.quiesce();

    send(whoami("w1", "s1"));
    await network.quiesce();
    primary.current.emit({ type: "error", code: "bad", message: "This Picky session does not recognize the CLI caller context.", commandId: "w1" });
    await network.quiesce();

    expect(client.framesOfType("error")).toMatchObject([{ commandId: "w1", message: "This Picky session does not recognize the CLI caller context." }]);
  });
});
