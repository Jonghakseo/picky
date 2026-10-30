/**
 * The Host creates the Pickles the primary asks for (step 2f): it starts the session's child through the lifecycle, sends that child
 * the creation command on its own connection, and answers once the child created the session and clients can see it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeNetwork, type FakeConnection, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PickleCreator, type CreationLifecycle } from "./pickle-creator.js";

class FakeLifecycle implements CreationLifecycle {
  readonly started: Array<{ sessionId: string; cwd: string | undefined }> = [];
  readonly created: Array<{ sessionId: string; generation: number }> = [];
  readonly failed: string[] = [];
  startFailure?: Error;

  async createForHost(sessionId: string, cwd: string | undefined): Promise<{ generation: number; port: number }> {
    this.started.push({ sessionId, cwd });
    if (this.startFailure) throw this.startFailure;
    return { generation: 1, port: 2000 };
  }

  noteCreated(sessionId: string, generation: number): void {
    this.created.push({ sessionId, generation });
  }

  noteCreationFailed(sessionId: string): void {
    this.failed.push(sessionId);
  }
}

const context = { id: "context-1", source: "text", capturedAt: "2026-10-22T00:00:00.000Z", cwd: "/work", screenshots: [], inkMarks: [], warnings: [] } as never;
const request = { context, title: "Review", instructions: "Look at it", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false };

function setup(options: { projectionWait?: (sessionId: string, timeoutMs: number) => Promise<void>; commandTimeoutMs?: number; dock?: boolean } = {}) {
  const network = new FakeNetwork();
  const child: FakeDaemon = network.addDaemon(2000);
  const lifecycle = new FakeLifecycle();
  const received: Array<Record<string, unknown>> = [];
  const projectionWaits: Array<{ sessionId: string; timeoutMs: number }> = [];
  /** What the child does with the creation command. */
  const behavior: { react: (connection: FakeConnection, frame: Record<string, unknown>) => void } = {
    react: (connection, frame) => connection.emit({ type: "ack", commandId: frame.id }),
  };
  child.onReceive = (connection, frame) => {
    received.push(frame);
    behavior.react(connection, frame);
  };
  const dockCalls: string[] = [];
  const recordedFolders: string[] = [];
  const creator = new PickleCreator({
    lifecycle,
    folders: { recordStart: (cwd) => recordedFolders.push(cwd) },
    ...(options.dock ? { dock: { place: async (sessionId, groupName) => { dockCalls.push(`place ${sessionId} ${groupName}`); }, cancel: (sessionId) => { dockCalls.push(`cancel ${sessionId}`); } } } : {}),
    topology: { childFor: (sessionId) => ({ sessionId, generation: 1, port: 2000 }) },
    connector: network.connector,
    awaitProjected: async (sessionId, timeoutMs) => {
      projectionWaits.push({ sessionId, timeoutMs });
      await options.projectionWait?.(sessionId, timeoutMs);
    },
    mintSessionId: () => "session-minted",
    ...(options.commandTimeoutMs ? { commandTimeoutMs: options.commandTimeoutMs } : {}),
    log: () => {},
  });
  return { creator, lifecycle, network, child, received, projectionWaits, behavior, dockCalls, recordedFolders };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a Pickle the primary asked the Host to create", () => {
  it("starts the child for the session it names, and sends it the creation command with the notification choices", async () => {
    const { creator, lifecycle, received, behavior } = setup();
    behavior.react = (connection, frame) => {
      connection.emit({ type: "pickleSessionUpdated", commandId: frame.id, session: { id: "session-minted", title: "Review", status: "running", cwd: "/work" } });
      connection.emit({ type: "ack", commandId: frame.id });
    };

    const result = await creator.create(request);

    expect(lifecycle.started).toEqual([{ sessionId: "session-minted", cwd: "/work" }]);
    expect(received).toMatchObject([{ type: "createPickleFromHandoff", sessionId: "session-minted", title: "Review", instructions: "Look at it", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false, context: { id: "context-1" } }]);
    expect(result).toMatchObject({ sessionId: "session-minted", title: "Review", cwd: "/work", session: { id: "session-minted", status: "running" } });
    expect(lifecycle.created).toEqual([{ sessionId: "session-minted", generation: 1 }]);
    expect(lifecycle.failed).toEqual([]);
  });

  it("sends a blank Pickle as createEmptyPickleSession and names it by its id when the child reports no session", async () => {
    const { creator, received } = setup();

    const result = await creator.create({ context, empty: true, notifyMainOnCompletion: false, notifyMacOSOnCompletion: true });

    expect(received).toMatchObject([{ type: "createEmptyPickleSession", sessionId: "session-minted", notifyMainOnCompletion: false, notifyMacOSOnCompletion: true }]);
    expect(received[0]).not.toHaveProperty("title");
    expect(result).toEqual({ sessionId: "session-minted", title: "session-minted" });
  });

  it("answers only after the clients that keep a session view were given the session, and gives them a bound", async () => {
    let release!: () => void;
    const { creator, projectionWaits, lifecycle } = setup({ projectionWait: () => new Promise<void>((resolve) => { release = resolve; }) });
    let answered = false;
    const pending = creator.create(request).then((result) => { answered = true; return result; });

    await vi.waitFor(() => expect(projectionWaits).toEqual([{ sessionId: "session-minted", timeoutMs: 5_000 }]));
    expect(answered).toBe(false);
    // The child already has the session by then: commands for it need not wait for a report.
    expect(lifecycle.created).toHaveLength(1);

    release();
    await expect(pending).resolves.toMatchObject({ sessionId: "session-minted" });
  });

  it("fails with the child's reason when the child rejects the creation, and tells the lifecycle so it stops a child that never had the session", async () => {
    const { creator, lifecycle, behavior, projectionWaits } = setup();
    behavior.react = (connection, frame) => connection.emit({ type: "error", commandId: frame.id, code: "bad_message", message: "Failed to start runtime: boom" });

    await expect(creator.create(request)).rejects.toThrow("Failed to start runtime: boom");

    expect(lifecycle.failed).toEqual(["session-minted"]);
    expect(lifecycle.created).toEqual([]);
    expect(projectionWaits).toEqual([]);
  });

  it("fails when the child does not answer in time", async () => {
    vi.useFakeTimers();
    const { creator, lifecycle, behavior } = setup({ commandTimeoutMs: 20_000 });
    behavior.react = () => {};
    const outcome = creator.create(request).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(20_000);

    expect(await outcome).toMatchObject({ message: expect.stringContaining("did not create the session in time") });
    expect(lifecycle.failed).toEqual(["session-minted"]);
  });

  it("fails when the child's connection closes before it answers", async () => {
    const { creator, behavior } = setup();
    behavior.react = (connection) => connection.drop();

    await expect(creator.create(request)).rejects.toThrow("closed the connection");
  });

  it("records the folder the child reported for the Pickle as a started one, and no folder when the creation fails", async () => {
    const created = setup();
    created.behavior.react = (connection, frame) => {
      connection.emit({ type: "pickleSessionUpdated", commandId: frame.id, session: { id: "session-minted", title: "Review", status: "running", cwd: "/work/resolved" } });
      connection.emit({ type: "ack", commandId: frame.id });
    };
    await created.creator.create(request);
    expect(created.recordedFolders).toEqual(["/work/resolved"]);

    const rejected = setup();
    rejected.behavior.react = (connection, frame) => connection.emit({ type: "error", code: "bad_message", message: "no", commandId: frame.id });
    await expect(rejected.creator.create(request)).rejects.toThrow();
    expect(rejected.recordedFolders).toEqual([]);
  });

  it("sends nothing and fails when the child cannot be started: the lifecycle already cleaned up after the start", async () => {
    const { creator, lifecycle, received } = setup();
    lifecycle.startFailure = new Error("The daemon for this session could not be started: exited before it was ready");

    await expect(creator.create(request)).rejects.toThrow("could not be started");

    expect(received).toEqual([]);
    expect(lifecycle.failed).toEqual([]);
  });

  it("refuses a request that is not blank and has no instructions before it starts a child", async () => {
    const { creator, lifecycle, received } = setup();

    await expect(creator.create({ context, notifyMainOnCompletion: false, notifyMacOSOnCompletion: false })).rejects.toThrow("no title or instructions");

    expect(received).toEqual([]);
    expect(lifecycle.started).toEqual([]);
    expect(lifecycle.failed).toEqual([]);
  });

  it("places a Pickle that names a group in the dock before its child exists, and not otherwise", async () => {
    const { creator, lifecycle, dockCalls } = setup({ dock: true });
    const order: string[] = [];
    const started = lifecycle.createForHost.bind(lifecycle);
    lifecycle.createForHost = async (sessionId, cwd) => { order.push(`child ${dockCalls.join(",")}`); return await started(sessionId, cwd); };

    await creator.create({ ...request, group: "Release" });
    await creator.create(request);

    // The dock had the Pickle before the child was asked for, and the second request touched it not at all.
    expect(order).toEqual(["child place session-minted Release", "child place session-minted Release"]);
    expect(dockCalls).toEqual(["place session-minted Release"]);
  });

  it("takes the Pickle back out of the group when its child cannot start, and when the child rejects the creation", async () => {
    const failing = setup({ dock: true });
    failing.lifecycle.startFailure = new Error("cannot start");
    await expect(failing.creator.create({ ...request, group: "Release" })).rejects.toThrow("cannot start");
    expect(failing.dockCalls).toEqual(["place session-minted Release", "cancel session-minted"]);

    const rejecting = setup({ dock: true });
    rejecting.behavior.react = (connection, frame) => connection.emit({ type: "error", code: "bad_message", message: "no", commandId: frame.id });
    await expect(rejecting.creator.create({ ...request, group: "Release" })).rejects.toThrow("no");
    expect(rejecting.dockCalls).toEqual(["place session-minted Release", "cancel session-minted"]);
    expect(rejecting.lifecycle.failed).toEqual(["session-minted"]);
  });
});
