import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, completionFrame, registrationCommand, snapshotFrame, transactionFrame, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { NESTED_SESSION_COMMAND_ROUTES } from "./command-routing.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import { SessionProjectionRemovedEventSchema } from "./session-removal-protocol.js";
import type { RelayTiming } from "./session-relay.js";

const HOST_EPOCH = "host-test";

class Harness {
  readonly topology = new FakeTopology();
  readonly network = new FakeNetwork();
  readonly primary: FakeDaemon;
  readonly endpoint: SessionEndpoint;
  private readonly children = new Map<string, FakeDaemon>();
  private nextPort = 2000;

  constructor(options: { primaryReady?: boolean; timing?: Partial<RelayTiming> } = {}) {
    this.primary = this.network.addDaemon(1000);
    if (options.primaryReady !== false) this.topology.setPrimary(1000);
    this.endpoint = new SessionEndpoint({
      topology: this.topology,
      connector: this.network.connector,
      directory: new SessionDirectory(HOST_EPOCH),
      timing: { backoff: { initialMs: 1, maxMs: 4 }, ...options.timing },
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

  describe("a client that reads slowly", () => {
    const SLOW = 9 * 1024 * 1024;

    /** The first snapshot fills the client's buffer past the high mark, so the Host stops reading the daemon; its completion then waits. */
    async function pausedBeforeCompletion(timing: Partial<RelayTiming> = {}, silentChild = false) {
      vi.useFakeTimers();
      const h = new Harness({ timing });
      if (silentChild) h.readyChild("c1");
      const { client, send } = h.connect();
      send(registrationCommand("X"));
      await h.quiesce();
      client.buffered = SLOW;
      h.primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
      await h.quiesce();
      h.primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
      await h.quiesce();
      expect(h.primary.current.paused).toBe(true);
      return { h, client };
    }

    it("is not told the bootstrap is partial while the Host is not reading its daemons", async () => {
      const { h, client } = await pausedBeforeCompletion();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);

      client.buffered = 0;
      await vi.advanceTimersByTimeAsync(100);
      await h.quiesce();
      const completions = client.framesOfType("sessionProjectionBootstrapComplete");
      expect(completions).toHaveLength(1);
      expect(completions[0]).toMatchObject({ bootstrapId: "X", sessionIds: ["s1"] });
      expect(completions[0]).not.toHaveProperty("partial");
    });

    it("gets a partial bootstrap once the pause outlasts the absolute bound", async () => {
      const { client } = await pausedBeforeCompletion({ bootstrapMaxMs: 120_000 });
      await vi.advanceTimersByTimeAsync(119_000);
      expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "X", partial: true }]);
    });

    it("still gives up on a silent daemon after 30 s of reading once the pause is over", async () => {
      const { h, client } = await pausedBeforeCompletion({}, true);
      await vi.advanceTimersByTimeAsync(100_000);
      client.buffered = 0;
      await vi.advanceTimersByTimeAsync(100);
      await h.quiesce();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(client.framesOfType("sessionProjectionBootstrapComplete")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "X", sessionIds: ["s1"], partial: true }]);
    });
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

  it("a session one connection reports after another's registration went out is not removed by that other's older completion", async () => {
    // 2026-11-09: a new Pickle's child bootstrapped empty on the app's and the phone's links, then created the session. The
    // Host read the session's snapshot on one link before the other link's empty completion, took that completion as proof
    // the session was gone, and closed every client mid-creation.
    const h = new Harness();
    const app = h.connect();
    app.send(registrationCommand("X", "desktop"));
    const phone = h.connect();
    phone.send(registrationCommand("Z"));
    await h.quiesce();
    for (const id of ["X", "Z"]) h.primary.open.find((connection) => registrationIds(connection).includes(id))?.emit(completionFrame(id, "p-e1", []));
    await h.quiesce();

    const child = h.readyChild("c1");
    await h.quiesce();
    const appLink = child.open.find((connection) => registrationIds(connection).includes("X"));
    const phoneLink = child.open.find((connection) => registrationIds(connection).includes("Z"));
    expect(appLink).toBeDefined();
    expect(phoneLink).toBeDefined();
    // The child answered both registrations before it had the session, then created it.
    phoneLink?.emit(completionFrame("Z", "c-e1", []));
    phoneLink?.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 0 }));
    await h.quiesce();
    appLink?.emit(completionFrame("X", "c-e1", []));
    appLink?.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 0 }));
    await h.quiesce();

    expect(app.client.closedWith).toBeUndefined();
    expect(phone.client.closedWith).toBeUndefined();
    expect(app.client.framesOfType("sessionProjectionSnapshot").map((frame) => frame.sessionId)).toContain("c1");
    expect(phone.client.framesOfType("sessionProjectionSnapshot").map((frame) => frame.sessionId)).toContain("c1");
  });
});

describe("session endpoint command routing", () => {
  it("sends a complete* command to the upstream that delivered the request, ahead of its sessionId", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    h.primary.current.emit({ type: "externalEntryRequested", requestId: "r1" });
    await h.quiesce();
    send({ id: "k1", protocolVersion: "x", type: "completeExternalEntryRequest", requestId: "r1", sessionId: "c1" });
    // An unknown request falls back to the primary, still not the owner of the carried sessionId.
    send({ id: "k2", protocolVersion: "x", type: "completeExternalEntryRequest", requestId: "unknown", sessionId: "c1" });
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["k1", "k2"]);
    expect(child.current.received).toEqual([]);
  });

  it("sends a complete* command to a child that delivered the request", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    child.current.emit({ type: "externalEntryRequested", requestId: "r2" });
    await h.quiesce();
    send({ id: "k3", protocolVersion: "x", type: "completeExternalEntryRequest", requestId: "r2" });
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["k3"]);
    expect(h.primary.current.received).toEqual([]);
  });

  it("returns completeDeviceControl to the daemon that asked for the run, child or primary", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    child.current.emit({ type: "deviceControlRequested", requestId: "device-control-1" });
    h.primary.current.emit({ type: "deviceControlRequested", requestId: "device-control-2" });
    await h.quiesce();
    send({ id: "d1", protocolVersion: "x", type: "completeDeviceControl", requestId: "device-control-1", result: {} });
    send({ id: "d2", protocolVersion: "x", type: "completeDeviceControl", requestId: "device-control-2", result: {} });
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["d1"]);
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["d2"]);
  });

  it("sends a device control run to the daemon that holds the caller's session, and one without a caller context to the primary", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    const request = { steps: [{ op: "confirm", label: "Go" }] };
    send({ id: "r1", protocolVersion: "x", type: "runDeviceControl", request, callerContext: { bindingId: "b1", sessionId: "c1", piSessionId: "pi-1", generation: 0 } });
    send({ id: "r2", protocolVersion: "x", type: "runDeviceControl", request });
    send({ id: "r3", protocolVersion: "x", type: "getDeviceControlStatus" });
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["r1"]);
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["r2", "r3"]);
  });

  it("sends the app's main question commands to the primary, the daemon that owns the main agent, and starts no child for them", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    const request = { id: "app-q-1", sessionId: "picky", method: "askUserQuestion", questions: [], createdAt: "2026-05-01T00:00:00.000Z" };
    send({ id: "q1", protocolVersion: "x", type: "askMainQuestion", request });
    send({ id: "q2", protocolVersion: "x", type: "withdrawMainQuestion", requestId: "app-q-1" });
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["q1", "q2"]);
    expect(child.current.received).toEqual([]);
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

  it("gives up on a child that is still starting after the hold: a lend, a start, and a margin (40 s)", async () => {
    vi.useFakeTimers();
    const h = new Harness();
    const { client, send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(followUp("f1", "c1"));
    await vi.advanceTimersByTimeAsync(39_999);
    expect(client.framesOfType("error")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.framesOfType("error")).toMatchObject([{ code: "sessionOwnerUnavailable", commandId: "f1" }]);
  });

  // parity: P21-093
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

  // parity: P21-093
  it("answers primaryUnavailable when the primary stays unreachable for 10 s", async () => {
    vi.useFakeTimers();
    const h = new Harness({ primaryReady: false });
    const { client, send } = h.connect();
    send({ id: "l1", protocolVersion: "x", type: "listMainMessages" });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(client.framesOfType("error")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.framesOfType("error")).toMatchObject([{ code: "primaryUnavailable", commandId: "l1" }]);
  });
});

function command(id: string, type: string, fields: object = {}): object {
  return { id, protocolVersion: "x", type, ...fields };
}

describe("session endpoint commands that name a session but belong to the primary", () => {
  it.each([
    ["notifyMainOfPickleCompletion", { sessionId: "c1", prompt: "done" }],
  ])("sends %s to the primary even though a child owns the session", async (type, fields) => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    send(command("k1", type, fields));
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["k1"]);
    expect(child.current.received).toEqual([]);
  });

  it("sends a command the table lists for the owner to the owner, and one it does not list there too", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    send(command("o1", "renameSession", { sessionId: "c1", title: "New name" }));
    send(command("o2", "awaitPickleSessionTerminal", { sessionId: "c1" }));
    send(command("o3", "aCommandAddedLater", { sessionId: "c1" }));
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["o1", "o2", "o3"]);
    expect(h.primary.current.received).toEqual([]);
  });

  it.each(Object.entries(NESTED_SESSION_COMMAND_ROUTES))("routes %s by the session id nested in its payload, as its table entry says", async (type, entry) => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const { send } = h.connect();
    await h.quiesce();
    // Build the frame from the entry's path, so a new entry is exercised without a hand-written case.
    const payload: Record<string, unknown> = {};
    let cursor = payload;
    entry.path.forEach((key, index) => {
      if (index === entry.path.length - 1) cursor[key] = "c1";
      else cursor = (cursor[key] = {}) as Record<string, unknown>;
    });
    send(command("n1", type, payload));
    await h.quiesce();
    const [reached, other] = entry.route.to === "owner" ? [child, h.primary] : [h.primary, child];
    expect(reached.current.frames.map((frame) => frame.id)).toEqual(["n1"]);
    expect(other.current.received).toEqual([]);
  });

  it("holds an asyncTaskCommand for a child that is still starting, never sending it to the primary", async () => {
    const h = new Harness();
    const { send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(command("a1", "asyncTaskCommand", { command: { type: "cancelAsyncTask", sessionId: "c1" } }));
    await h.quiesce();
    expect(h.primary.current.received).toEqual([]);
    const child = h.network.addDaemon(2000);
    h.topology.readyChild("c1", 1, 2000);
    h.endpoint.topologyChanged();
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["a1"]);
  });

  it("holds createPickleFromHandoff that names its session for that child, while one that names none goes to the primary", async () => {
    const h = new Harness();
    const { send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(command("h1", "createPickleFromHandoff", { sessionId: "c1", context: { id: "ctx" }, title: "T", instructions: "I" }));
    send(command("h2", "createPickleFromHandoff", { context: { id: "ctx" }, title: "T", instructions: "I" }));
    await h.quiesce();
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["h2"]);
    const child = h.network.addDaemon(2000);
    h.topology.readyChild("c1", 1, 2000);
    h.endpoint.topologyChanged();
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["h1"]);
  });

  it("holds createEmptyPickleSession for a child that is still starting and delivers it there, never to the primary", async () => {
    const h = new Harness();
    const { send } = h.connect();
    await h.quiesce();
    h.topology.startChild("c1", 1, 2000);
    send(command("e1", "createEmptyPickleSession", { sessionId: "c1", context: { id: "ctx" } }));
    await h.quiesce();
    expect(h.primary.current.received).toEqual([]);
    const child = h.network.addDaemon(2000);
    h.topology.readyChild("c1", 1, 2000);
    h.endpoint.topologyChanged();
    await h.quiesce();
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["e1"]);
    expect(h.primary.current.received).toEqual([]);
  });
});

describe("session endpoint commands every daemon receives", () => {
  // parity: P20-208, P19-110
  it.each(["reloadPlugins", "reloadPiAuthentication"])("sends %s to every live daemon once, after telling the client how many will answer", async (type) => {
    const h = new Harness();
    const childA = h.readyChild("a");
    const childB = h.readyChild("b");
    const { client, send } = h.connect();
    await h.quiesce();
    send(command("r1", type));
    await h.quiesce();

    for (const daemon of [h.primary, childA, childB]) expect(daemon.current.frames.filter((frame) => frame.id === "r1")).toHaveLength(1);
    expect(client.framesOfType("commandFanout")).toMatchObject([{ commandId: "r1", daemonCount: 3 }]);

    // Every daemon's own reply reaches the client, behind the count.
    for (const daemon of [h.primary, childA, childB]) {
      daemon.current.emit({ type: "pluginsReloaded", requestId: "r1", pickyReloaded: true, pickleReloadedCount: 0, pickleAbortedCount: 0, pickleDeferredCount: 0 });
      daemon.current.emit({ type: "ack", commandId: "r1" });
    }
    await h.quiesce();
    expect(client.framesOfType("pluginsReloaded")).toHaveLength(3);
    expect(client.framesOfType("ack").map((frame) => frame.commandId)).toEqual(["r1", "r1", "r1"]);
    const order = client.frames.map((frame) => frame.type);
    expect(order.indexOf("commandFanout")).toBeLessThan(order.indexOf("pluginsReloaded"));
  });

  it("reports a reload as in flight until every daemon has answered it, so the lifecycle lets no child leave meanwhile", async () => {
    const h = new Harness();
    const childA = h.readyChild("a");
    h.readyChild("b");
    h.connect();
    const { send } = h.connect();
    await h.quiesce();
    expect(h.endpoint.fanoutInFlight()).toBe(false);

    send(command("r1", "reloadPlugins"));
    await h.quiesce();
    expect(h.endpoint.fanoutInFlight()).toBe(true);

    h.primary.current.emit({ type: "ack", commandId: "r1" });
    childA.current.emit({ type: "ack", commandId: "r1" });
    await h.quiesce();
    expect(h.endpoint.fanoutInFlight()).toBe(true);

    // The last daemon is gone instead of answering: nothing is owed by it any more.
    h.childExits("b");
    await h.quiesce();
    expect(h.endpoint.fanoutInFlight()).toBe(false);
  });

  it("counts only the daemons that are live now", async () => {
    const h = new Harness();
    h.readyChild("a");
    h.readyChild("b");
    const { client, send } = h.connect();
    await h.quiesce();
    h.childExits("b");
    await h.quiesce();
    send(command("r1", "reloadPlugins"));
    await h.quiesce();
    expect(client.framesOfType("commandFanout")).toMatchObject([{ commandId: "r1", daemonCount: 2 }]);
  });

  it("holds the command for a daemon that is between sockets, and counts it once it is back", async () => {
    const h = new Harness();
    const child = h.readyChild("a");
    const { client, send } = h.connect();
    await h.quiesce();
    child.accepting = false;
    child.current.drop();
    await h.network.elapse(20);
    send(command("r1", "reloadPlugins"));
    await h.network.elapse(20);
    expect(client.framesOfType("commandFanout")).toEqual([]);
    expect(h.primary.current.received).toEqual([]);

    child.accepting = true;
    await h.network.elapse(20);
    expect(client.framesOfType("commandFanout")).toMatchObject([{ commandId: "r1", daemonCount: 2 }]);
    expect(h.primary.current.frames.map((frame) => frame.id)).toEqual(["r1"]);
    expect(child.current.frames.map((frame) => frame.id)).toEqual(["r1"]);
  });
});

describe("session endpoint deleted sessions", () => {
  async function twoClientsWithSession(h: Harness): Promise<{ deleting: ReturnType<Harness["connect"]>; other: ReturnType<Harness["connect"]> }> {
    const child = h.readyChild("c1");
    const deleting = h.connect();
    deleting.send(registrationCommand("X"));
    await h.quiesce();
    child.current.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    child.current.emit(completionFrame("X", "c-e1", ["c1"]));
    h.primary.current.emit(completionFrame("X", "p-e1", []));
    await h.quiesce();
    const other = h.connect();
    other.send(registrationCommand("Y"));
    await h.quiesce();
    return { deleting, other };
  }

  it("drops the session from the table when the daemon acks its deletion, and tells the other connections without closing them", async () => {
    const h = new Harness();
    const { deleting, other } = await twoClientsWithSession(h);
    const bystander = h.connect(); // connected, but holds no projection view
    await h.quiesce();
    const childUpstream = h.network.daemons.get(2000)?.open[0];
    deleting.send(command("d1", "deleteSession", { sessionId: "c1" }));
    await h.quiesce();
    expect(childUpstream?.frames.some((frame) => frame.id === "d1")).toBe(true);
    expect(other.client.closedWith).toBeUndefined();

    childUpstream?.emit({ type: "ack", commandId: "d1" });
    await h.quiesce();
    expect(h.endpoint.directory.presentSessionIds()).toEqual([]);
    expect(other.client.closedWith).toBeUndefined();
    const removals = other.client.framesOfType("sessionProjectionRemoved");
    expect(removals).toHaveLength(1);
    expect(SessionProjectionRemovedEventSchema.parse(removals[0])).toMatchObject({ sessionId: "c1" });
    // The client that deleted it keeps its connection, gets the ack, and needs no removal frame.
    expect(deleting.client.closedWith).toBeUndefined();
    expect(deleting.client.framesOfType("ack").map((frame) => frame.commandId)).toContain("d1");
    expect(deleting.client.framesOfType("sessionProjectionRemoved")).toEqual([]);
    expect(bystander.client.framesOfType("sessionProjectionRemoved")).toEqual([]);
    expect(bystander.client.closedWith).toBeUndefined();

    // A connection that bootstraps afterwards is not told about the session.
    const again = h.connect();
    again.send(registrationCommand("Z"));
    await h.quiesce();
    h.primary.current.emit(completionFrame("Z", "p-e1", []));
    h.network.daemons.get(2000)?.current.emit(completionFrame("Z", "c-e1", []));
    await h.quiesce();
    expect(again.client.framesOfType("sessionProjectionBootstrapComplete")).toMatchObject([{ bootstrapId: "Z", sessionIds: [] }]);
  });

  it("does not let a projection frame that was already on its way bring the deleted session back", async () => {
    const h = new Harness();
    const { deleting, other } = await twoClientsWithSession(h);
    const childUpstream = h.network.daemons.get(2000)?.open[0];
    deleting.send(command("d1", "deleteSession", { sessionId: "c1" }));
    await h.quiesce();
    childUpstream?.emit({ type: "ack", commandId: "d1" });
    await h.quiesce();
    const before = other.client.framesOfType("sessionProjectionTransaction").length;
    childUpstream?.emit(transactionFrame("c1", { epoch: "c-e1", baseRevision: 1, revision: 2, title: "late" }));
    await h.quiesce();
    expect(other.client.framesOfType("sessionProjectionTransaction")).toHaveLength(before);
    expect(h.endpoint.directory.presentSessionIds()).toEqual([]);
  });

  it("admits a session again once a client creates one under the id of a deleted session", async () => {
    const h = new Harness();
    const { deleting } = await twoClientsWithSession(h);
    const childUpstream = h.network.daemons.get(2000)?.open[0];
    deleting.send(command("d1", "deleteSession", { sessionId: "c1" }));
    await h.quiesce();
    childUpstream?.emit({ type: "ack", commandId: "d1" });
    await h.quiesce();
    deleting.send(command("n1", "createEmptyPickleSession", { sessionId: "c1", context: {} }));
    await h.quiesce();
    childUpstream?.emit(snapshotFrame("c1", { epoch: "c-e2", revision: 1, title: "again" }));
    await h.quiesce();
    expect(h.endpoint.directory.presentSessionIds()).toEqual(["c1"]);
    expect(deleting.client.framesOfType("sessionProjectionSnapshot").filter((frame) => frame.sessionId === "c1").at(-1)).toMatchObject({ epoch: h.endpoint.directory.hostEpoch, projection: { title: "again" } });
  });

  it("keeps the session when the daemon rejects the deletion", async () => {
    const h = new Harness();
    const { deleting, other } = await twoClientsWithSession(h);
    const childUpstream = h.network.daemons.get(2000)?.open[0];
    deleting.send(command("d1", "deleteSession", { sessionId: "c1" }));
    await h.quiesce();
    childUpstream?.emit({ type: "error", code: "bad_message", message: "no", commandId: "d1" });
    await h.quiesce();
    expect(h.endpoint.directory.presentSessionIds()).toEqual(["c1"]);
    expect(other.client.closedWith).toBeUndefined();
    expect(deleting.client.framesOfType("error")).toMatchObject([{ commandId: "d1" }]);
  });

  it("ignores an ack for the same command id from a daemon the deletion did not go to", async () => {
    const h = new Harness();
    const { deleting, other } = await twoClientsWithSession(h);
    deleting.send(command("d1", "deleteSession", { sessionId: "c1" }));
    await h.quiesce();
    h.primary.current.emit({ type: "ack", commandId: "d1" });
    await h.quiesce();
    expect(h.endpoint.directory.presentSessionIds()).toEqual(["c1"]);
    expect(other.client.closedWith).toBeUndefined();
  });
});

describe("session endpoint runtime release commits", () => {
  const commit = (id: string, sessionId = "c1") => command(id, "commitRuntimeRelease", { sessionId, releaseToken: "t", daemonInstanceId: "d", runtimeInstanceId: "r" });
  const ackedFor = (client: FakeClient, id: string) => client.framesOfType("ack").some((frame) => frame.commandId === id);

  async function commitSent(h: Harness) {
    const child = h.readyChild("c1");
    const { client, send } = h.connect();
    await h.quiesce();
    send(commit("r1"));
    await h.quiesce();
    return { child, client, send };
  }

  it("goes to the child that owns the session", async () => {
    const h = new Harness();
    const { child } = await commitSent(h);
    expect(child.current.frames.some((frame) => frame.id === "r1" && frame.type === "commitRuntimeRelease")).toBe(true);
    expect(h.primary.current.frames.some((frame) => frame.id === "r1")).toBe(false);
  });

  it("holds the child's ack until its process has exited, then forwards that ack", async () => {
    const h = new Harness();
    const { child, client } = await commitSent(h);
    child.current.emit({ type: "ack", commandId: "r1" });
    await h.quiesce();
    expect(ackedFor(client, "r1")).toBe(false);
    expect(client.framesOfType("error")).toEqual([]);

    h.topology.processExited("c1", 1);
    await h.quiesce();
    expect(ackedFor(client, "r1")).toBe(true);
    expect(h.topology.stops).toEqual([]);
  });

  it("still forwards the ack when the supervisor reports the exit before the ack frame is read", async () => {
    const h = new Harness();
    const { child, client } = await commitSent(h);
    // The child wrote its ack and exited; the Host noticed the exit first and the ack is still in flight.
    child.current.emit({ type: "ack", commandId: "r1" });
    h.topology.processExited("c1", 1);
    h.childExits("c1");
    await h.quiesce();
    expect(ackedFor(client, "r1")).toBe(true);
    expect(client.framesOfType("error")).toEqual([]);
  });

  it("stops a child that acked but does not exit: SIGTERM after the grace, SIGKILL grace handed to the supervisor, ack after the exit", async () => {
    const h = new Harness({ timing: { releaseExitGraceMs: 20, releaseKillGraceMs: 7 } });
    const { child, client } = await commitSent(h);
    child.current.emit({ type: "ack", commandId: "r1" });
    await h.network.elapse(5);
    expect(h.topology.stops).toEqual([]);
    await h.network.elapse(40);
    expect(h.topology.stops).toEqual([{ sessionId: "c1", generation: 1, killGraceMs: 7 }]);
    expect(ackedFor(client, "r1")).toBe(false);
    h.topology.processExited("c1", 1);
    await h.quiesce();
    expect(ackedFor(client, "r1")).toBe(true);
  });

  it("tells the client when the child's socket closes before it acked", async () => {
    const h = new Harness();
    const { child, client } = await commitSent(h);
    child.current.drop();
    h.childExits("c1");
    await h.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "r1", code: "sessionOwnerUnavailable" }]);
    expect(ackedFor(client, "r1")).toBe(false);
    // A late ack from a dead socket changes nothing.
    h.topology.processExited("c1", 1);
    await h.quiesce();
    expect(ackedFor(client, "r1")).toBe(false);
  });

  it("forwards a rejection at once and leaves the child alone", async () => {
    const h = new Harness({ timing: { releaseExitGraceMs: 10 } });
    const { child, client } = await commitSent(h);
    child.current.emit({ type: "error", code: "async_control_blocked", message: "Release token does not match the prepared release", commandId: "r1" });
    await h.network.elapse(30);
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "r1", code: "async_control_blocked" }]);
    expect(h.topology.stops).toEqual([]);
  });

  it("tells the client when an acked commit is evicted from the pending set before the exit", async () => {
    const h = new Harness();
    const { child, client, send } = await commitSent(h);
    child.current.emit({ type: "ack", commandId: "r1" });
    await h.quiesce();
    // 1024 more commits push the oldest one, already acked and waiting for the exit, out of the set.
    for (let index = 0; index < 1_024; index += 1) send(commit(`more-${index}`));
    await h.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: "r1", code: "releaseCommitUntracked" }]);
    expect(ackedFor(client, "r1")).toBe(false);
    // The exit that follows does not produce a second answer for the evicted command.
    h.topology.processExited("c1", 1);
    await h.quiesce();
    expect(client.framesOfType("error").filter((frame) => frame.commandId === "r1")).toHaveLength(1);
    expect(ackedFor(client, "r1")).toBe(false);
  });

  it("does not hold an ack from the primary, which rejects a release no child owns", async () => {
    const h = new Harness();
    const { client, send } = h.connect();
    await h.quiesce();
    send(commit("r2", "no-child"));
    await h.quiesce();
    h.primary.current.emit({ type: "ack", commandId: "r2" });
    await h.quiesce();
    expect(ackedFor(client, "r2")).toBe(true);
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

  it("paces a slow client instead of closing it, and delivers every daemon frame in order once it catches up", async () => {
    const h = new Harness();
    const { client } = h.connect();
    await h.quiesce();
    // A startup burst (every session's snapshot) outruns the client: 9 MiB is waiting in its socket.
    client.buffered = 9 * 1024 * 1024;
    h.primary.current.emit({ type: "mainMessageAppended", message: { index: 0 } });
    await h.quiesce();
    for (let index = 1; index < 5; index += 1) h.primary.current.emit({ type: "mainMessageAppended", message: { index } });
    await h.quiesce();
    const delivered = (): unknown[] => client.framesOfType("mainMessageAppended").map((frame) => (frame.message as { index: number }).index);
    expect(delivered()).toEqual([0]);
    expect(client.closedWith).toBeUndefined();

    client.buffered = 0;
    await h.network.elapse(60);
    expect(delivered()).toEqual([0, 1, 2, 3, 4]);
    expect(client.closedWith).toBeUndefined();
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

describe("awaiting a session's first frame at every client", () => {
  it("resolves once every client that keeps a session view has been sent a frame for the session, and not before", async () => {
    const h = new Harness();
    const child = h.readyChild("c1");
    const app = h.connect();
    const phone = h.connect();
    app.send(registrationCommand("app-reg"));
    phone.send(registrationCommand("phone-reg"));
    await h.quiesce();

    let done = false;
    const projected = h.endpoint.awaitSessionProjected("c1", 60_000).then(() => { done = true; });
    child.connections.at(-1)?.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    await h.quiesce();
    expect(done).toBe(false);
    // Both clients are subscribed to the same child through their own socket: each is given the frame by its own upstream.
    for (const connection of child.open) connection.emit(snapshotFrame("c1", { epoch: "c-e1", revision: 1 }));
    await h.quiesce();
    await projected;

    expect(done).toBe(true);
    expect(app.client.framesOfType("sessionProjectionSnapshot").map((frame) => frame.sessionId)).toContain("c1");
    expect(phone.client.framesOfType("sessionProjectionSnapshot").map((frame) => frame.sessionId)).toContain("c1");
  });

  it("waits for a subscribed client that has not been sent the session yet, up to its bound", async () => {
    vi.useFakeTimers();
    const h = new Harness();
    h.readyChild("c1");
    const app = h.connect();
    app.send(registrationCommand("app-reg"));
    await vi.advanceTimersByTimeAsync(10);

    let done = false;
    void h.endpoint.awaitSessionProjected("c1", 5_000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("does not wait for a connection that keeps no session view", async () => {
    const h = new Harness();
    h.readyChild("c1");
    const bare = h.connect();
    bare.send({ id: "bridge-only", protocolVersion: "x", type: "registerAppCapabilities", capabilities: ["externalEntry"], profile: "core" });
    await h.quiesce();

    await expect(h.endpoint.awaitSessionProjected("c1", 5_000)).resolves.toBeUndefined();
  });
});

describe("a creation command a child answers with an error", () => {
  it("is reported to the topology, so a child that never had the session can be stopped, and an ack is not", async () => {
    const h = new Harness();
    const child = h.readyChild("n1");
    const app = h.connect();
    app.send(registrationCommand("reg"));
    await h.quiesce();

    app.send({ id: "create-ok", protocolVersion: "x", type: "createEmptyPickleSession", sessionId: "n1", context: { id: "c" } });
    await h.quiesce();
    child.current.emit({ type: "ack", commandId: "create-ok" });
    await h.quiesce();
    expect(h.topology.failedCreations).toEqual([]);

    app.send({ id: "create-bad", protocolVersion: "x", type: "createPickleFromHandoff", sessionId: "n1", context: { id: "c" }, title: "T", instructions: "I" });
    await h.quiesce();
    child.current.emit({ type: "error", commandId: "create-bad", code: "bad_message", message: "Failed to start runtime" });
    await h.quiesce();

    expect(h.topology.failedCreations).toEqual(["n1"]);
    expect(app.client.framesOfType("error")).toMatchObject([{ commandId: "create-bad", message: "Failed to start runtime" }]);
  });
});
