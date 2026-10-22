import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, completionFrame, registrationCommand, snapshotFrame, type FakeDaemon } from "./__tests__/session-testkit.js";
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

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-dock-layout-"));
  store = new DockLayoutStore(dockLayoutPath(root));
  await store.ready;
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), dockLayoutStore: store, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function connect(): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const registerWithLayout = (id: string) => ({ id, protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "dockLayout"], profile: "desktop" });
const layoutCommand = (id: string, type: string, fields: object) => ({ id, protocolVersion: PROTOCOL, type, ...fields });
const typesOf = (client: FakeClient): unknown[] => client.frames.map((frame) => frame.type);
const shapeOf = (client: FakeClient): string[] => {
  const layout = (client.framesOfType("dockLayoutSnapshot").at(-1)?.layout ?? { entries: [] }) as { entries: Array<{ kind: string; id?: string; group?: { id: string; memberSessionIDs: string[] } }> };
  return layout.entries.map((entry) => (entry.kind === "session" ? String(entry.id) : `${entry.group?.id}[${entry.group?.memberSessionIDs.join(",")}]`));
};

describe("a client that registers dockLayout", () => {
  it("is given the snapshot before any session frame, and the daemons never see the capability", async () => {
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    primary.current.emit({ type: "ack", commandId: "X" });
    await network.quiesce();

    const order = typesOf(client);
    expect(order.indexOf("dockLayoutSnapshot")).toBeGreaterThan(-1);
    expect(order.indexOf("dockLayoutSnapshot")).toBeLessThan(order.indexOf("sessionProjectionSnapshot"));
    expect(client.framesOfType("dockLayoutSnapshot")[0]).toMatchObject({ revision: 0, seeded: false, layout: { entries: [] } });
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")).toMatchObject({ id: "X", capabilities: ["sessionProjectionV2"], profile: "desktop" });
  });

  it("is refused a registration that names only dockLayout", async () => {
    const { client, send } = connect();
    send({ id: "X", protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["dockLayout"] });
    await network.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ code: "bad_message", commandId: "X" }]);
    expect(primary.current.frames.filter((frame) => frame.type === "registerAppCapabilities")).toEqual([]);
  });

  it("takes the seed, answers it with the snapshot that carries its id and then the ack, and never forwards it", async () => {
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "a" }] } }));
    await vi.waitFor(() => expect(client.framesOfType("ack").some((frame) => frame.commandId === "seed-1")).toBe(true));
    const snapshots = client.framesOfType("dockLayoutSnapshot");
    expect(snapshots.at(-1)).toMatchObject({ commandId: "seed-1", revision: 1, seeded: true });
    expect(typesOf(client).indexOf("dockLayoutSnapshot", 1)).toBeLessThan(typesOf(client).lastIndexOf("ack"));
    expect(primary.current.frames.map((frame) => frame.type)).toEqual(["registerAppCapabilities"]);
  });

  it("gets a session the primary reports appended to the layout, after the session's own frame", async () => {
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "a" }] } }));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["a"]));
    primary.current.emit(snapshotFrame("fresh", { epoch: "p-e1", revision: 1 }));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["a", "fresh"]));
    expect(typesOf(client).lastIndexOf("sessionProjectionSnapshot")).toBeLessThan(typesOf(client).lastIndexOf("dockLayoutSnapshot"));
  });

  it("drops a session from the layout when the daemon acks its deletion, and one the primary's completed bootstrap omits", async () => {
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    primary.current.emit(snapshotFrame("keep", { epoch: "p-e1", revision: 1 }));
    primary.current.emit(snapshotFrame("doomed", { epoch: "p-e1", revision: 1 }));
    send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "keep" }, { kind: "session", id: "doomed" }, { kind: "session", id: "ghost" }] } }));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["keep", "doomed", "ghost"]));

    // The only daemon completed its bootstrap and lists neither "ghost" nor anything it never reported: a complete view.
    primary.current.emit(completionFrame("X", "p-e1", ["keep", "doomed"]));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["keep", "doomed"]));

    send({ id: "del-1", protocolVersion: PROTOCOL, type: "deleteSession", sessionId: "doomed" });
    await network.quiesce();
    primary.current.emit({ type: "ack", commandId: "del-1" });
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["keep"]));
  });

  it("does not prune while a child has not completed a bootstrap", async () => {
    const child = network.addDaemon(2000);
    topology.readyChild("c1", 1, child.port);
    endpoint.topologyChanged();
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "c1" }, { kind: "session", id: "ghost" }] } }));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["c1", "ghost"]));
    primary.current.emit(completionFrame("X", "p-e1", []));
    await network.quiesce();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shapeOf(client)).toEqual(["c1", "ghost"]);

    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", ["c1"]));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["c1"]));
  });

  it("prunes after a restarted Host's returns started, without another bootstrap", async () => {
    topology.reconciled = false;
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "ghost" }] } }));
    await vi.waitFor(() => expect(shapeOf(client)).toEqual(["ghost"]));
    primary.current.emit(completionFrame("X", "p-e1", []));
    await network.quiesce();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The completion arrived, but the Host is not sure yet what the primary has lent.
    expect(shapeOf(client)).toEqual(["ghost"]);

    topology.reconciled = true;
    endpoint.topologyChanged();
    await vi.waitFor(() => expect(shapeOf(client)).toEqual([]));
  });

  it("tells every opted-in client about a change one of them made, and nobody else", async () => {
    const actor = connect();
    const watcher = connect();
    const bystander = connect();
    actor.send(registerWithLayout("A"));
    watcher.send(registerWithLayout("W"));
    bystander.send(registrationCommand("B"));
    await network.quiesce();
    actor.send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [{ kind: "session", id: "a" }] } }));
    await vi.waitFor(() => expect(shapeOf(watcher.client)).toEqual(["a"]));
    expect(watcher.client.framesOfType("dockLayoutSnapshot").every((frame) => frame.commandId === undefined)).toBe(true);
    expect(bystander.client.framesOfType("dockLayoutSnapshot")).toEqual([]);
    // A client that did not register the capability cannot use the commands.
    bystander.send(layoutCommand("nope", "createDockGroup", { groupId: "G" }));
    await network.quiesce();
    expect(bystander.client.framesOfType("error")).toMatchObject([{ code: "dockLayoutNotRegistered", commandId: "nope" }]);
    // Registration upstream stays verbatim for a client that did not opt in.
    expect(primary.connections.flatMap((connection) => connection.frames).filter((frame) => frame.id === "B")).toMatchObject([{ capabilities: ["sessionProjectionV2"] }]);
  });

  it("answers a malformed command with invalidCommand and changes nothing", async () => {
    const { client, send } = connect();
    send(registerWithLayout("X"));
    await network.quiesce();
    send(layoutCommand("bad-1", "moveDockGroup", { groupId: "G", placement: { kind: "before" } }));
    await network.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ code: "invalidCommand", commandId: "bad-1" }]);
    expect(store.snapshot().revision).toBe(0);
  });

  it("stops sending to a client whose connection closed", async () => {
    const actor = connect();
    const leaver = new FakeClient();
    const connection = endpoint.connect(leaver);
    actor.send(registerWithLayout("A"));
    connection.receive(JSON.stringify(registerWithLayout("L")));
    await network.quiesce();
    connection.closed();
    const before = leaver.sent.length;
    actor.send(layoutCommand("seed-1", "seedDockLayout", { layout: { entries: [] } }));
    await vi.waitFor(() => expect(actor.client.framesOfType("ack").some((frame) => frame.commandId === "seed-1")).toBe(true));
    expect(leaver.sent.length).toBe(before);
  });
});
