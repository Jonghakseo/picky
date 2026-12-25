import { beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, completionFrame, snapshotFrame, transactionFrame, type FakeDaemon } from "./__tests__/session-testkit.js";
import { RepositoryClientQueries, HANDOFF_BYTES } from "./repository-queries.js";
import type { RepositoryQuery } from "./repository/repository-types.js";
import type { RepositoryRemoteAction } from "./repository/repository-service.js";
import type { AnswerPart, AnswerSink, QueryHandle, RemoteSink, RepositoryQueryRunner } from "./repository/repository-worker-host.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";

interface StartedQuery {
  request: { cwd: string; query: RepositoryQuery; fingerprintOnly: boolean };
  sink: AnswerSink;
  nextCalls: number;
  cancelled: boolean;
}

interface StartedRemote {
  request: { cwd: string; action: RepositoryRemoteAction };
  sink: RemoteSink;
}

/** A worker the test drives by hand: it sees the requests, and answers when the test says so. */
class ScriptedRunner implements RepositoryQueryRunner {
  readonly started: StartedQuery[] = [];
  readonly remotes: StartedRemote[] = [];

  runRemote(request: StartedRemote["request"], sink: RemoteSink): void {
    this.remotes.push({ request, sink });
  }

  start(request: StartedQuery["request"], sink: AnswerSink): QueryHandle {
    const query: StartedQuery = { request, sink, nextCalls: 0, cancelled: false };
    this.started.push(query);
    return { next: () => { query.nextCalls += 1; }, cancel: () => { query.cancelled = true; } };
  }
}

const part = (index: number, final: boolean): AnswerPart => ({ part: index, final, body: `body-${index}`, ...(final ? { fingerprint: "f".repeat(64) } : {}) });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let runner: ScriptedRunner;
let network: FakeNetwork;
let topology: FakeTopology;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;

beforeEach(() => {
  runner = new ScriptedRunner();
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), repository: runner, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});

function connect(): { client: FakeClient; send: (frame: object) => void; close: () => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)), close: () => connection.closed() };
}

const register = (id: string, capabilities: string[]) => ({ id, protocolVersion: PROTOCOL, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", ...capabilities], profile: "core" });
const queryCommand = (id: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL, type: "queryRepository", cwd: "/work", query: { kind: "probe" }, ...fields });
const resultsOf = (client: FakeClient) => client.framesOfType("repositoryResult");
const errorsOf = (client: FakeClient) => client.framesOfType("error");

async function registered(capabilities: string[] = ["repository"], registrationId = `reg-${Math.random().toString(36).slice(2)}`): Promise<ReturnType<typeof connect>> {
  const peer = connect();
  peer.send(register(registrationId, capabilities));
  await network.quiesce();
  return peer;
}

describe("repository queries through the relay", () => {
  it("refuses a client that did not register the capability, and keeps the capability from the daemons", async () => {
    const plain = await registered([]);
    plain.send(queryCommand("q1"));
    const withCapability = await registered();
    await network.quiesce();

    expect(errorsOf(plain.client)).toMatchObject([{ code: "repositoryNotRegistered", commandId: "q1" }]);
    expect(runner.started).toEqual([]);
    // `primary.current` is the upstream of the client that registered last: it named `repository`, and the daemon was told only the rest.
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")).toMatchObject({ capabilities: ["sessionProjectionV2"] });
    expect(withCapability.client.framesOfType("error")).toEqual([]);
  });

  it("refuses a query that is not valid without starting anything", async () => {
    const peer = await registered();
    peer.send(queryCommand("q1", { query: { kind: "blame" } }));
    peer.send(queryCommand("q2", { cwd: "relative/folder" }));
    peer.send({ id: "q3", protocolVersion: PROTOCOL, type: "cancelRepositoryQuery" });
    await network.quiesce();
    expect(errorsOf(peer.client)).toMatchObject([
      { code: "invalidCommand", commandId: "q1" },
      { code: "invalidCommand", commandId: "q2" },
      { code: "invalidCommand", commandId: "q3" },
    ]);
    expect(runner.started).toEqual([]);
  });

  it("hands the query to the worker and sends its parts to the asking client only", async () => {
    const asker = await registered();
    const other = await registered();
    asker.send(queryCommand("q1", { query: { kind: "diff", scope: { kind: "branch" }, repository: { isGitRepository: true } }, fingerprintOnly: true }));
    await network.quiesce();

    expect(runner.started).toHaveLength(1);
    expect(runner.started[0]?.request).toEqual({ cwd: "/work", query: { kind: "diff", scope: { kind: "branch" }, repository: { isGitRepository: true } }, fingerprintOnly: true });
    runner.started[0]?.sink.part(part(0, true));
    expect(resultsOf(asker.client)).toMatchObject([{ commandId: "q1", part: 0, final: true, body: "body-0", fingerprint: "f".repeat(64) }]);
    expect(resultsOf(other.client)).toEqual([]);
  });

  it("asks for the next part only while the client's socket has room, and other sessions' frames flow meanwhile", async () => {
    const peer = await registered(["repository"], "X");
    primary.current.emit(snapshotFrame("s1", { epoch: "p-e1", revision: 1 }));
    primary.current.emit(completionFrame("X", "p-e1", ["s1"]));
    await network.quiesce();
    peer.send(queryCommand("q1"));
    await network.quiesce();
    const query = runner.started[0]!;

    // The first part leaves the socket over its limit: no further part is asked for, however long it takes.
    peer.client.buffered = HANDOFF_BYTES + 1;
    query.sink.part(part(0, false));
    await wait(60);
    expect(query.nextCalls).toBe(0);

    // A session frame of another daemon still reaches the client while the answer waits.
    const before = peer.client.sent.length;
    primary.current.emit(transactionFrame("s1", { epoch: "p-e1", baseRevision: 1, revision: 2, title: "renamed" }));
    await network.quiesce();
    expect(peer.client.sent.length).toBeGreaterThan(before);
    expect(query.nextCalls).toBe(0);

    peer.client.buffered = 0;
    await wait(60);
    expect(query.nextCalls).toBe(1);
    query.sink.part(part(1, true));
    expect(resultsOf(peer.client).map((frame) => [frame.part, frame.final])).toEqual([[0, false], [1, true]]);
  });

  // parity: P23-245
  it("ends a query on cancelRepositoryQuery and sends nothing more for it", async () => {
    const peer = await registered();
    peer.send(queryCommand("q1"));
    await network.quiesce();
    const query = runner.started[0]!;
    query.sink.part(part(0, false));

    peer.send({ id: "c1", protocolVersion: PROTOCOL, type: "cancelRepositoryQuery", commandId: "q1" });
    peer.send({ id: "c2", protocolVersion: PROTOCOL, type: "cancelRepositoryQuery", commandId: "never-existed" });
    await network.quiesce();
    expect(query.cancelled).toBe(true);
    query.sink.part(part(1, true));
    expect(resultsOf(peer.client)).toHaveLength(1);
    expect(errorsOf(peer.client)).toEqual([]);
  });

  it("ends a client's queries when its connection closes, and leaves another client's alone", async () => {
    const leaving = await registered();
    const staying = await registered();
    leaving.send(queryCommand("q1"));
    staying.send(queryCommand("q1"));
    await network.quiesce();
    expect(runner.started).toHaveLength(2);

    leaving.close();
    expect(runner.started.map((query) => query.cancelled)).toEqual([true, false]);
    runner.started[1]?.sink.part(part(0, true));
    expect(resultsOf(staying.client)).toHaveLength(1);
  });

  it("tells the client when the worker fails the query", async () => {
    const peer = await registered();
    peer.send(queryCommand("q1"));
    await network.quiesce();
    runner.started[0]?.sink.failed();
    expect(errorsOf(peer.client)).toMatchObject([{ code: "repositoryUnavailable", commandId: "q1" }]);
  });

  it("answers a second query with an id already running by refusing it, and keeps the first", async () => {
    const peer = await registered();
    peer.send(queryCommand("q1"));
    peer.send(queryCommand("q1"));
    await network.quiesce();
    expect(runner.started).toHaveLength(1);
    expect(errorsOf(peer.client)).toMatchObject([{ code: "invalidCommand", commandId: "q1" }]);
    runner.started[0]?.sink.part(part(0, true));
    expect(resultsOf(peer.client)).toHaveLength(1);
  });
});

const remoteCommand = (id: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL, type: "runRepositoryRemote", cwd: "/work", action: "push", ...fields });
const remoteResultsOf = (client: FakeClient) => client.framesOfType("repositoryRemoteResult");

describe("push and pull through the relay", () => {
  it("hands the run to the worker and sends its result to the asking client only", async () => {
    const asker = await registered();
    const other = await registered();
    asker.send(remoteCommand("r1", { action: "pull" }));
    await network.quiesce();

    expect(runner.remotes.map((remote) => remote.request)).toEqual([{ cwd: "/work", action: "pull" }]);
    runner.remotes[0]?.sink.result({ exitCode: 1, output: "fatal: no remote", durationMs: 12 });
    expect(remoteResultsOf(asker.client)).toMatchObject([{ commandId: "r1", exitCode: 1, output: "fatal: no remote" }]);
    expect(remoteResultsOf(other.client)).toEqual([]);
    expect(errorsOf(asker.client)).toEqual([]);
  });

  it("refuses a client without the capability and a command that is not valid, without starting anything", async () => {
    const plain = await registered([]);
    plain.send(remoteCommand("r1"));
    const peer = await registered();
    peer.send(remoteCommand("r2", { action: "fetch" }));
    peer.send(remoteCommand("r3", { cwd: "relative" }));
    await network.quiesce();
    expect(errorsOf(plain.client)).toMatchObject([{ code: "repositoryNotRegistered", commandId: "r1" }]);
    expect(errorsOf(peer.client)).toMatchObject([{ code: "invalidCommand", commandId: "r2" }, { code: "invalidCommand", commandId: "r3" }]);
    expect(runner.remotes).toEqual([]);
  });

  it("does not stop a run when its client cancels or disconnects, and drops the result of a client that is gone", async () => {
    const leaving = await registered();
    const staying = await registered();
    leaving.send(remoteCommand("r1"));
    staying.send(remoteCommand("r1"));
    await network.quiesce();
    staying.send({ id: "c1", protocolVersion: PROTOCOL, type: "cancelRepositoryQuery", commandId: "r1" });
    await network.quiesce();

    leaving.close();
    expect(runner.started).toEqual([]);
    runner.remotes[0]?.sink.result({ exitCode: 0, output: "pushed", durationMs: 5 });
    runner.remotes[1]?.sink.result({ exitCode: 0, output: "pushed", durationMs: 5 });
    expect(remoteResultsOf(leaving.client)).toEqual([]);
    expect(remoteResultsOf(staying.client)).toMatchObject([{ commandId: "r1", exitCode: 0 }]);
  });

  it("refuses an id that is already running, a query or a push, and tells the client when the worker fails the run", async () => {
    const peer = await registered();
    peer.send(remoteCommand("r1"));
    peer.send(remoteCommand("r1"));
    peer.send(queryCommand("r1"));
    await network.quiesce();
    expect(runner.remotes).toHaveLength(1);
    expect(runner.started).toHaveLength(0);
    expect(errorsOf(peer.client)).toMatchObject([{ code: "invalidCommand", commandId: "r1" }, { code: "invalidCommand", commandId: "r1" }]);

    runner.remotes[0]?.sink.failed();
    expect(errorsOf(peer.client).at(-1)).toMatchObject({ code: "repositoryUnavailable", commandId: "r1" });
    peer.send(remoteCommand("r1"));
    await network.quiesce();
    expect(runner.remotes).toHaveLength(2);
  });
});

describe("a client that does not take the answer", () => {
  it("is given up on after the stall time: the worker ends the query and the client gets an error", async () => {
    const runnerOfOne = new ScriptedRunner();
    const events: Array<Record<string, unknown>> = [];
    const errors: Array<[string, string]> = [];
    const queries = new RepositoryClientQueries(
      runnerOfOne,
      { sendEvent: (body) => events.push(body), sendError: (commandId, code) => errors.push([commandId, code]), bufferedAmount: () => HANDOFF_BYTES * 4 },
      { pollMs: 5, stallMs: 60 },
    );
    queries.query({ id: "q1", protocolVersion: PROTOCOL, type: "queryRepository", cwd: "/work", query: { kind: "probe" } });
    runnerOfOne.started[0]?.sink.part(part(0, false));
    await wait(200);
    expect(runnerOfOne.started[0]).toMatchObject({ nextCalls: 0, cancelled: true });
    expect(errors).toEqual([["q1", "repositoryUnavailable"]]);
    expect(events).toHaveLength(1);
  });
});
