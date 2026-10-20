import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, completionFrame, registrationCommand, snapshotFrame, transactionFrame, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const HOST_EPOCH = "host-test";

class Harness {
  readonly topology = new FakeTopology();
  readonly network = new FakeNetwork();
  readonly primary: FakeDaemon;
  readonly endpoint: SessionEndpoint;
  private readonly children = new Map<string, FakeDaemon>();
  private nextPort = 2000;

  constructor(options: { primaryReady?: boolean } = {}) {
    this.primary = this.network.addDaemon(1000);
    if (options.primaryReady !== false) this.topology.setPrimary(1000);
    this.endpoint = new SessionEndpoint({
      topology: this.topology,
      connector: this.network.connector,
      directory: new SessionDirectory(HOST_EPOCH),
      timing: { backoff: { initialMs: 1, maxMs: 4 } },
    });
  }

  /** A ready child for the session, as the supervisor reports it. */
  readyChild(sessionId: string, generation = 1): FakeDaemon {
    const key = `${sessionId}#${generation}`;
    let daemon = this.children.get(key);
    if (!daemon) {
      daemon = this.network.addDaemon(this.nextPort++);
      this.children.set(key, daemon);
    }
    this.topology.readyChild(sessionId, generation, daemon.port);
    this.endpoint.topologyChanged();
    return daemon;
  }

  childExits(sessionId: string): void {
    this.topology.removeChild(sessionId);
    this.endpoint.topologyChanged();
  }

  connect(): { client: FakeClient; send: (frame: object | string) => void } {
    const client = new FakeClient();
    const connection = this.endpoint.connect(client);
    return { client, send: (frame) => connection.receive(typeof frame === "string" ? frame : JSON.stringify(frame)) };
  }

  quiesce(): Promise<void> {
    return this.network.quiesce();
  }
}

function typesReceived(connection: FakeConnection): unknown[] {
  return connection.frames.map((frame) => frame.type);
}

function registrationIds(connection: FakeConnection): unknown[] {
  return connection.frames.filter((frame) => frame.type === "registerAppCapabilities").map((frame) => frame.id);
}

function followUp(id: string, sessionId: string): object {
  return { id, protocolVersion: "x", type: "followUp", sessionId, text: "go" };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("session endpoint hello and bootstrap merge", () => {
  it("says hello as a daemon and sends the client's registration to every daemon unchanged", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    expect(client.frames[0]).toMatchObject({ type: "hello", serverName: "picky-agentd" });
    expect(client.frames[0]).not.toHaveProperty("instance");
    await h.quiesce();

    const text = '{"id":"X",  "protocolVersion":"x","type":"registerAppCapabilities","capabilities":["sessionProjectionV2"],"profile":"core"}';
    send(text);
    await h.quiesce();
    expect(h.primary.current.received).toEqual([text]);
    expect(child.current.received).toEqual([text]);
  });

  it("answers one merged completion once every daemon completed, and acks as soon as the primary does", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();

    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 3 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    h.primary.current.emit({ type: "ack", commandId: "X" });
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
    expect(client.framesOfType("ack")).toMatchObject([{ commandId: "X" }]);

    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", ["c1"]));
    child.current.emit({ type: "ack", commandId: "X" });
    await h.quiesce();

    expect(client.framesOfType("sessionProjectionSnapshot").map((frame) => [frame.sessionId, frame.epoch, frame.revision])).toEqual([
      ["s1", HOST_EPOCH, 4],
      ["c1", HOST_EPOCH, 2],
    ]);
    const completions = client.framesOfType("sessionProjectionBootstrapComplete");
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ epoch: HOST_EPOCH, bootstrapId: "X" });
    expect([...(completions[0]?.sessionIds as string[])].sort()).toEqual(["c1", "s1"]);
    expect(completions[0]).not.toHaveProperty("partial");
    expect(client.framesOfType("ack")).toMatchObject([{ commandId: "X" }]);
  });

  it("acks a registration without waiting for a child that never answers", async () => {
    const h = new Harness();
    h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit({ type: "ack", commandId: "X" });
    await h.quiesce();
    expect(client.framesOfType("ack")).toMatchObject([{ commandId: "X" }]);
  });

  it("forwards the primary's rejection of a registration instead of an ack", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    child.current.emit({ type: "ack", commandId: "X" });
    h.primary.current.emit({ type: "error", code: "bad_message", message: "no", commandId: "X" });
    await h.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ code: "bad_message", commandId: "X" }]);
    expect(client.framesOfType("ack")).toEqual([]);
  });

  it("forwards a second registration and acks it once, without a second client bootstrap", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(completionFrame("X", "p-e1", []));
    h.primary.current.emit({ type: "ack", commandId: "X" });
    await h.quiesce();

    send(registrationCommand("Y"));
    await h.quiesce();
    expect(registrationIds(h.primary.current)).toEqual(["X", "Y"]);
    h.primary.current.emit({ type: "ack", commandId: "Y" });
    await h.quiesce();
    expect(client.framesOfType("ack").map((frame) => frame.commandId)).toEqual(["X", "Y"]);
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toHaveLength(1);
  });

  it("stops waiting for a daemon that fails to complete within 30 s", async () => {
    vi.useFakeTimers();
    const h = new Harness();
    h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "X", sessionIds: ["s1"], partial: true }]);
  });

  it("keeps waiting for a daemon whose socket closes mid-fan-out and counts its completion after it reconnects", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await h.quiesce();
    child.current.drop();
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);

    await h.network.quiesce({ timers: true });
    expect(registrationIds(child.current)).toEqual(["X~1"]);
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X~1", "c-e1", ["c1"]));
    await h.quiesce();
    const completions = client.framesOfType("sessionProjectionBootstrapComplete");
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ bootstrapId: "X" });
    expect([...(completions[0]?.sessionIds as string[])].sort()).toEqual(["c1", "s1"]);
    expect(completions[0]).not.toHaveProperty("partial");
  });

  it("waits for a daemon whose link has no socket when the registration arrives", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.network.elapse(20);
    send(registrationCommand("X"));
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await h.network.elapse(20);
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);

    child.accepting = true;
    await h.network.elapse(20);
    expect(registrationIds(child.current)).toEqual(["X"]);
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", ["c1"]));
    await h.quiesce();
    const completions = client.framesOfType("sessionProjectionBootstrapComplete");
    expect(completions).toHaveLength(1);
    expect([...(completions[0]?.sessionIds as string[])].sort()).toEqual(["c1", "s1"]);
    expect(completions[0]).not.toHaveProperty("partial");
  });

  it("completes as partial when a daemon exits before it completed", async () => {
    const h = new Harness();
    h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
    h.childExits("c1");
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "X", sessionIds: ["s1"], partial: true }]);
  });

  it("completes as partial when a daemon's completion is not authoritative", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e2", []));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ sessionIds: ["s1"], partial: true }]);
  });

  it("delivers a held command to a reconnected child only after it registered again", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.network.elapse(20);
    send(followUp("f1", "c1"));
    child.accepting = true;
    await h.network.elapse(20);
    expect(typesReceived(child.current)).toEqual(["registerAppCapabilities", "followUp"]);
    expect(registrationIds(child.current)).toEqual(["X~1"]);
  });
});

describe("session endpoint revisions and ownership", () => {
  it("keeps a client's revisions rising when the owner changes from a child to the primary to a respawned child", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();

    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 5 }));
    child.current.emit(transactionFrame("c1", { epoch: "c-e1", baseRevision: 5, revision: 6 }));
    await h.quiesce();
    h.childExits("c1");
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("c1", { epoch: "p-e1", revision: 2 }));
    h.primary.current.emit(transactionFrame("c1", { epoch: "p-e1", baseRevision: 2, revision: 3 }));
    await h.quiesce();
    const respawned = h.readyChild("c1", 2);
    await h.quiesce();
    respawned.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    await h.quiesce();

    const revisions = client.frames
      .filter((frame) => frame.sessionId === "c1")
      .map((frame) => frame.revision as number);
    expect(revisions).toHaveLength(5);
    expect([...revisions].sort((a, b) => a - b)).toEqual(revisions);
    expect(new Set(revisions).size).toBe(revisions.length);
    // A transaction's base still lines up with the frame before it.
    const txns = client.framesOfType("sessionProjectionTransaction");
    expect(txns.map((frame) => [frame.baseRevision, frame.revision])).toEqual([[6, 7], [10, 11]]);
    expect(client.frames.every((frame) => frame.epoch === undefined || frame.epoch === HOST_EPOCH)).toBe(true);
  });

  it("drops a frame from a daemon that is not the session's owner", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("c1", { epoch: "p-e1", revision: 9 }));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionSnapshot")).toEqual([]);
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionSnapshot")).toHaveLength(1);
  });

  it("forwards every other event byte for byte", async () => {
    const h = new Harness();
    const { client } = h.connect();
    await h.quiesce();
    const raw = '{"type":"mainMessageAppended",  "message":{"id":"m"}}';
    h.primary.current.emit(raw);
    await h.quiesce();
    expect(client.sent.at(-1)).toBe(raw);
  });

  it("sends a command to the daemon's upstream as the original text", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    const text = '{"id":"f1","protocolVersion":"x",  "type":"followUp","sessionId":"c1","text":"go"}';
    send(text);
    await h.quiesce();
    expect(child.current.received).toEqual([text]);
    expect(h.primary.current.received).toEqual([]);
  });
});

describe("session endpoint bootstrap completion acceptance and removal", () => {
  async function registeredWithSessions(h: Harness): Promise<{ client: FakeClient; send: (frame: object | string) => void }> {
    const connection = h.connect();
    connection.send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(snapshotFrame("s2", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1", "s2"]));
    await h.quiesce();
    return connection;
  }

  it("ignores a completion with another id, a repeat, and one at another epoch", async () => {
    const h = new Harness();
    const { client } = await registeredWithSessions(h);
    h.primary.current.emit(completionFrame("stale", "p-e1", []));
    h.primary.current.emit(completionFrame("X", "p-e1", []));
    h.primary.current.emit(completionFrame("X", "p-other", []));
    await h.quiesce();
    expect(client.closedWith).toBeUndefined();
    const completions = client.framesOfType("sessionProjectionBootstrapComplete");
    expect(completions).toHaveLength(1);
    expect([...(completions[0]?.sessionIds as string[])].sort()).toEqual(["s1", "s2"]);
  });

  it("a stale completion does not settle the client's bootstrap", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(completionFrame("stale", "p-e1", []));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
  });

  it("an epoch mismatch settles the bootstrap but removes nothing", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e2", []));
    await h.quiesce();
    expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ sessionIds: ["s1"] }]);
  });

  it("a bootstrap whose snapshots carried two epochs removes nothing", async () => {
    const h = new Harness();
    const { client } = await registeredWithSessions(h);
    h.primary.current.drop();
    await h.network.quiesce({ timers: true });
    expect(registrationIds(h.primary.current)).toEqual(["X~1"]);
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(snapshotFrame("s3", { epoch: "p-other", revision: 1 }));
    h.primary.current.emit(completionFrame("X~1", "p-e1", ["s1"]));
    await h.quiesce();
    expect(client.closedWith).toBeUndefined();
  });

  it("a removal from an upstream's re-bootstrap closes every session connection", async () => {
    const h = new Harness();
    const first = await registeredWithSessions(h);
    const firstUpstream = h.primary.current;
    const second = h.connect();
    await h.quiesce();
    firstUpstream.drop();
    await h.network.quiesce({ timers: true });
    // First's upstream reconnected; its registration repeats under a derived id.
    const reconnected = h.primary.open.find((connection) => registrationIds(connection).includes("X~1"));
    expect(reconnected).toBeDefined();
    reconnected?.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    reconnected?.emit(completionFrame("X~1", "p-e1", ["s1"]));
    await h.quiesce();
    expect(first.client.closedWith).toEqual({ code: 4000, reason: "membership-changed" });
    expect(second.client.closedWith).toEqual({ code: 4000, reason: "membership-changed" });
  });

  it("a removal in a client's own registration is in its completion, and other clients reconnect", async () => {
    const h = new Harness();
    const first = await registeredWithSessions(h);
    const second = h.connect();
    second.send(registrationCommand("Z"));
    await h.quiesce();
    const secondUpstream = h.primary.current;
    expect(registrationIds(secondUpstream)).toEqual(["Z"]);
    secondUpstream.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    secondUpstream.emit(completionFrame("Z", "p-e1", ["s1"]));
    await h.quiesce();
    expect(second.client.closedWith).toBeUndefined();
    expect(second.client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "Z", sessionIds: ["s1"] }]);
    expect(first.client.closedWith).toEqual({ code: 4000, reason: "membership-changed" });
  });

  it("a child's bootstrap that omits its own session removes only that session", async () => {
    const h = new Harness();
    const first = h.connect();
    first.send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    const child = h.readyChild("c1");
    await h.quiesce();
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", []));
    await h.quiesce();
    // The child joined after the registration, so this is a re-bootstrap: clients reconnect.
    expect(first.client.closedWith).toEqual({ code: 4000, reason: "membership-changed" });

    const again = h.connect();
    again.send(registrationCommand("Y"));
    await h.quiesce();
    h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    h.primary.current.emit(completionFrame("Y", "p-e1", ["s1"]));
    child.current.emit(completionFrame("Y", "c-e1", []));
    await h.quiesce();
    expect(again.client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ sessionIds: ["s1"] }]);
  });

  it("a respawned child that completes before its own snapshot removes nothing", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(completionFrame("X", "p-e1", []));
    const first = h.readyChild("c1");
    await h.quiesce();
    first.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    first.current.emit(completionFrame("X", "c-e1", ["c1"]));
    await h.quiesce();
    h.childExits("c1");
    const second = h.readyChild("c1", 2);
    await h.quiesce();
    second.current.emit(completionFrame("X", "c-e1", []));
    await h.quiesce();
    expect(client.closedWith).toBeUndefined();
  });

  it("a primary that never knew a released child's session cannot remove it", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.emit(completionFrame("X", "p-e1", []));
    const child = h.readyChild("c1");
    await h.quiesce();
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", ["c1"]));
    await h.quiesce();
    h.childExits("c1");
    await h.quiesce();
    h.primary.current.drop();
    await h.network.quiesce({ timers: true });
    const upstream = h.primary.current;
    upstream.emit(completionFrame("X~1", "p-e1", []));
    await h.quiesce();
    expect(client.closedWith).toBeUndefined();
  });
});

describe("session endpoint command routing", () => {
  it("sends a complete* command to the upstream that delivered the request, ahead of its sessionId", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    h.primary.current.emit({ type: "pickleHandoffRequested", requestId: "r1" });
    await h.quiesce();
    send({ id: "k1", protocolVersion: "x", type: "completePickleHandoff", requestId: "r1", sessionId: "c1" });
    // An unknown request falls back to the primary, still not the owner of the carried sessionId.
    send({ id: "k2", protocolVersion: "x", type: "completePickleHandoff", requestId: "unknown", sessionId: "c1" });
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["k1", "k2"]);
    expect(child.current.received).toEqual([]);
  });

  it("sends a complete* command to a child that delivered the request", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    child.current.emit({ type: "pickleBridgeRequested", requestId: "r2" });
    await h.quiesce();
    send({ id: "k3", protocolVersion: "x", type: "completePickleBridge", requestId: "r2" });
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["k3"]);
    expect(h.primary.current.received).toEqual([]);
  });

  it("routes by sessionId to the owner and everything else to the primary", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    send(followUp("f1", "c1"));
    send(followUp("f2", "never-reported"));
    send({ id: "l1", protocolVersion: "x", type: "listMainMessages" });
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["f1"]);
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["f2", "l1"]);
  });

  it("holds a command while its owner's upstream reconnects, then delivers it there and nowhere else", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.network.elapse(20);
    send(followUp("f1", "c1"));
    await h.network.elapse(20);
    expect(client.framesOfType("error")).toEqual([]);
    expect(h.primary.current.received).toEqual([]);

    child.accepting = true;
    await h.network.elapse(20);
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["f1"]);
    expect(h.primary.current.received).toEqual([]);
  });

  it("answers sessionOwnerUnavailable when the owner stays unreachable for 10 s", async () => {
    vi.useFakeTimers();
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.quiesce();
    send(followUp("f1", "c1"));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(client.framesOfType("error")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.framesOfType("error")).toMatchObject([{ code: "sessionOwnerUnavailable", commandId: "f1" }]);
  });

  it("re-resolves a held command when its owner changes", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.network.elapse(20);
    send(followUp("f1", "c1"));
    await h.network.elapse(20);
    h.childExits("c1");
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["f1"]);
  });

  it("holds a command for a child that is still starting, instead of sending it to the primary", async () => {
    const h = new Harness();
    const { send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(followUp("f1", "c1"));
    await h.quiesce();
    expect(h.primary.current.received).toEqual([]);
    const child = h.network.addDaemon(2000);
    h.topology.readyChild("c1", 1, 2000);
    h.endpoint.topologyChanged();
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["f1"]);
    expect(h.primary.current.received).toEqual([]);
  });

  it("falls back to the primary when the starting child's spawn fails", async () => {
    const h = new Harness();
    const { send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(followUp("f1", "c1"));
    await h.quiesce();
    h.childExits("c1");
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["f1"]);
  });

  it("gives up on a child that is still starting after 35 s", async () => {
    vi.useFakeTimers();
    const h = new Harness();
    const { client, send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(followUp("f1", "c1"));
    await vi.advanceTimersByTimeAsync(34_999);
    expect(client.framesOfType("error")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.framesOfType("error")).toMatchObject([{ code: "sessionOwnerUnavailable", commandId: "f1" }]);
  });

  it("queues commands until the primary is ready, in order, then delivers them", async () => {
    const h = new Harness({ primaryReady: false });
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    send({ id: "l1", protocolVersion: "x", type: "listMainMessages" });
    await h.quiesce();
    expect(h.primary.connections).toHaveLength(0);

    h.topology.setPrimary(1000);
    h.endpoint.topologyChanged();
    await h.quiesce();
    expect(typesReceived(h.primary.current)).toEqual(["registerAppCapabilities", "listMainMessages"]);
    expect(client.framesOfType("error")).toEqual([]);
  });

  it("answers primaryUnavailable when the primary is not ready within 120 s", async () => {
    vi.useFakeTimers();
    const h = new Harness({ primaryReady: false });
    const { client, send } = h.connect();
    send({ id: "l1", protocolVersion: "x", type: "listMainMessages" });
    await vi.advanceTimersByTimeAsync(119_999);
    expect(client.framesOfType("error")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.framesOfType("error")).toMatchObject([{ code: "primaryUnavailable", commandId: "l1" }]);
  });
});

describe("session endpoint upstream lifecycle", () => {
  it("registers a reconnected upstream again under a derived id", async () => {
    const h = new Harness();
    const { send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.primary.current.drop();
    await h.network.quiesce({ timers: true });
    expect(registrationIds(h.primary.current)).toEqual(["X~1"]);
    h.primary.current.drop();
    await h.network.quiesce({ timers: true });
    expect(registrationIds(h.primary.current)).toEqual(["X~2"]);
  });

  it("does not reconnect to a child the supervisor no longer holds, and swallows the acks of derived ids", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    h.childExits("c1");
    await h.network.quiesce({ timers: true });
    const attempts = child.connections.length;
    await h.network.quiesce({ timers: true });
    expect(child.connections).toHaveLength(attempts);
    expect(child.connections.at(-1)?.closed).toBe(true);

    h.primary.current.drop();
    await h.network.quiesce({ timers: true });
    h.primary.current.emit({ type: "ack", commandId: "X~1" });
    h.primary.current.emit({ type: "error", code: "bad_message", message: "no", commandId: "X~1" });
    await h.quiesce();
    // Only the registration the client sent is acked (once its upstreams settled), never a derived id.
    expect(client.framesOfType("ack").map((frame) => frame.commandId)).toEqual(["X"]);
    expect(client.framesOfType("error")).toEqual([]);
  });

  it("opens an upstream for a child that becomes ready and registers it with the client's registration", async () => {
    const h = new Harness();
    const { send } = h.connect();
    send(registrationCommand("X"));
    await h.quiesce();
    const child = h.readyChild("c1");
    await h.quiesce();
    expect(registrationIds(child.current)).toEqual(["X"]);
  });

  it("closes a session connection whose buffered output exceeds 64 MiB", async () => {
    const h = new Harness();
    const { client } = h.connect();
    await h.quiesce();
    client.buffered = 64 * 1024 * 1024 + 1;
    h.primary.current.emit({ type: "mainMessageAppended", message: {} });
    await h.quiesce();
    expect(client.closedWith?.code).toBe(1013);
    expect(client.sent.filter((text) => text.includes("mainMessageAppended"))).toEqual([]);
  });

  it("closes the upstreams of a connection that closed and keeps another client's", async () => {
    const h = new Harness();
    h.connect();
    await h.quiesce();
    const keptUpstream = h.primary.current;
    const leaving = new FakeClient();
    const connection = h.endpoint.connect(leaving);
    await h.quiesce();
    const leavingUpstream = h.primary.current;
    connection.closed();
    expect(leavingUpstream.closed).toBe(true);
    expect(keptUpstream.closed).toBe(false);
  });
});
