/**
 * `commitRuntimeRelease`: the last step of releasing an archived tracked Pickle's child. A child
 * that issued a release approval checks it against itself, finishes its session writes, answers,
 * and only then exits. These tests run the child's supervisor and its real WebSocket server in one
 * process; `onRuntimeReleaseReplied` stands in for the process exit.
 */
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasQuiescentReleasedAsyncOwner } from "./domain/session-supervisor-projection-policy.js";
import type { AsyncTaskCommand } from "./domain/async-task-contract.js";
import { PROTOCOL_VERSION, type EventEnvelope, type PickyAgentSession } from "./protocol.js";
import { MockRuntime, type MockRuntimeSession } from "./runtime/mock-runtime.js";
import type { AgentRuntime, RuntimeCreateOptions } from "./runtime/types.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const SESSION_ID = "session-1";
const roots: string[] = [];
const open: Array<() => Promise<void>> = [];
const supervisors: SessionSupervisor[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of open.splice(0)) await close();
  // A mock turn can still be writing its log when a test ends; let it land before the folder goes.
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.drainWrites(5_000)));
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** A scoped child store whose writes can be held back, to keep a write in flight. */
class GatedStore extends SessionStore {
  gate?: Promise<void>;
  override async save(session: PickyAgentSession): Promise<void> {
    await this.gate;
    await super.save(session);
  }
}

function holdWrites(store: GatedStore): () => void {
  let open!: () => void;
  store.gate = new Promise<void>((resolve) => { open = resolve; });
  return () => { store.gate = undefined; open(); };
}

interface ChildOptions {
  root?: string;
  /** Defaults to the child's own session; `undefined` builds a primary-mode supervisor. */
  childSessionId?: string | undefined;
  /** A fresh runtime for a restored session, as a respawned child has. */
  resumable?: boolean;
}

function mockRuntime(options: ChildOptions): { runtime: AgentRuntime; handles: MockRuntimeSession[] } {
  const mock = new MockRuntime({ trackAsyncWork: true });
  const handles: MockRuntimeSession[] = [];
  const runtime: AgentRuntime = {
    create: mock.create.bind(mock),
    prewarm: async (create?: RuntimeCreateOptions) => { const handle = await mock.prewarm(create) as MockRuntimeSession; handles.push(handle); return handle; },
    ...(options.resumable ? { resume: async (_path: string, create: RuntimeCreateOptions) => { const handle = await mock.prewarm(create) as MockRuntimeSession; handles.push(handle); return handle; } } : {}),
  };
  return { runtime, handles };
}

async function startChild(options: ChildOptions = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), "picky-release-commit-"));
  if (!options.root) roots.push(root);
  const store = new GatedStore(root, { scopeSessionId: SESSION_ID });
  const { runtime, handles } = mockRuntime(options);
  const supervisor = new SessionSupervisor(runtime, store, {
    sessionIdFactory: () => SESSION_ID,
    enableAsyncTasksForSession: () => true,
    childSessionId: "childSessionId" in options ? options.childSessionId : SESSION_ID,
  });
  supervisors.push(supervisor);
  await supervisor.load();
  const owner = () => supervisor.asyncControls.context(SESSION_ID);
  const command = <T extends AsyncTaskCommand["type"]>(type: T, fields: Omit<Extract<AsyncTaskCommand, { type: T }>, "type" | "requestId" | "sessionId" | "daemonInstanceId" | "runtimeInstanceId" | "workRevision" | "controlGeneration">): Extract<AsyncTaskCommand, { type: T }> => {
    const context = owner();
    return { type, requestId: type, sessionId: SESSION_ID, daemonInstanceId: context.daemonInstanceId, runtimeInstanceId: context.runtimeInstanceId!, workRevision: context.workRevision, controlGeneration: context.controlGeneration, ...fields } as Extract<AsyncTaskCommand, { type: T }>;
  };
  const create = () => supervisor.createEmptyPickleSession({ id: "context-1", source: "text", capturedAt: new Date().toISOString(), cwd: root, screenshots: [], inkMarks: [], warnings: [] });
  const approve = async () => {
    const prepared = await supervisor.executeAsyncTaskCommand(command("prepareSessionArchive", { archiveIntentId: "intent-1" }));
    const archived = await supervisor.executeAsyncTaskCommand(command("executeSessionArchive", { archiveIntentId: "intent-1", preparationId: prepared.preparationId!, mode: "continue" }));
    expect(archived.outcome).toBe("settled");
    const released = await supervisor.executeAsyncTaskCommand(command("prepareRuntimeRelease", { archiveIntentId: "intent-1", childGeneration: 1 }));
    expect(released.outcome).toBe("settled");
    return released.releaseApproval!;
  };
  return { root, store, supervisor, handles, owner, command, create, approve };
}

type Child = Awaited<ReturnType<typeof startChild>>;
type Approval = Awaited<ReturnType<Child["approve"]>>;

function commitFor(approval: Approval, overrides: Partial<{ releaseToken: string; daemonInstanceId: string; runtimeInstanceId: string }> = {}) {
  return { sessionId: SESSION_ID, releaseToken: approval.releaseToken, daemonInstanceId: approval.daemonInstanceId, runtimeInstanceId: approval.runtimeInstanceId, ...overrides };
}

describe("commitRuntimeRelease in the child that issued the approval", () => {
  it("disposes the runtime and puts a write that was in flight on disk before it answers; the exit follows the ack", async () => {
    const child = await startChild();
    await child.create();
    const approval = await child.approve();
    const replies: boolean[] = [];
    const server = new AgentdServer({ port: 0, token: "commit", supervisor: child.supervisor, onRuntimeReleaseReplied: (committed) => replies.push(committed) });
    const port = await server.start();
    open.push(() => server.stop());
    const ws = new WebSocket(`ws://127.0.0.1:${port}?token=commit`);
    open.push(async () => { ws.close(); });
    const events: EventEnvelope[] = [];
    ws.on("message", (data) => events.push(JSON.parse(String(data)) as EventEnvelope));
    await once(ws, "open");
    const dispose = vi.spyOn(child.handles[0]!, "dispose");

    // A write the child started is still on its way to disk when the commit arrives.
    const release = holdWrites(child.store);
    const pending = child.supervisor.setNotifyMacOSOnCompletion(SESSION_ID, true);
    ws.send(JSON.stringify({ id: "commit-1", protocolVersion: PROTOCOL_VERSION, type: "commitRuntimeRelease", ...commitFor(approval) }));
    await vi.waitFor(() => expect(dispose).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.some((event) => event.type === "ack" && event.commandId === "commit-1")).toBe(false);
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(replies).toEqual([]);
    expect((await child.store.loadReadOnly(SESSION_ID))?.notifyMacOSOnCompletion).not.toBe(true);

    release();
    await pending;
    await vi.waitFor(() => expect(events.some((event) => event.type === "ack" && event.commandId === "commit-1")).toBe(true));
    await vi.waitFor(() => expect(replies).toEqual([true]));
    const disk = await child.store.loadReadOnly(SESSION_ID);
    expect(disk?.notifyMacOSOnCompletion).toBe(true);
    // The released archive can still be restored by a fresh runtime.
    expect(hasQuiescentReleasedAsyncOwner(disk!)).toBe(true);
  });

  it("admits no more work for the session once it accepted", async () => {
    const child = await startChild();
    await child.create();
    const approval = await child.approve();
    await child.supervisor.commitRuntimeRelease(commitFor(approval));
    await expect(child.supervisor.followUp(SESSION_ID, "late")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.setSessionArchived(SESSION_ID, false)).rejects.toThrow(/exiting/);
    // Queue and scheduled-message commands would enqueue writes after the barrier drained.
    await expect(child.supervisor.scheduleMessage(SESSION_ID, "later", 60_000)).rejects.toThrow(/exiting/);
    await expect(child.supervisor.cancelScheduledMessage(SESSION_ID, "any")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.editScheduledMessage(SESSION_ID, "any", "text")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.sendScheduledMessageNow(SESSION_ID, "any")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.removeQueuedInput(SESSION_ID, "any")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.editQueuedFollowUp(SESSION_ID, "any", "text")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.sendQueuedFollowUpNow(SESSION_ID, "any")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.clearQueue(SESSION_ID, "all")).rejects.toThrow(/exiting/);
    await expect(child.supervisor.executeAsyncTaskCommand(child.command("prepareSessionArchive", { archiveIntentId: "again" }))).rejects.toThrow(/exiting/);
    await expect(child.supervisor.commitRuntimeRelease(commitFor(approval))).rejects.toThrow(/already committed/);
  });

  it("answers a failure after its fence with an error and exits, because the process is half torn down", async () => {
    const child = await startChild();
    await child.create();
    const approval = await child.approve();
    const replies: boolean[] = [];
    const server = new AgentdServer({ port: 0, token: "commit", supervisor: child.supervisor, onRuntimeReleaseReplied: (committed) => replies.push(committed) });
    const port = await server.start();
    open.push(() => server.stop());
    const ws = new WebSocket(`ws://127.0.0.1:${port}?token=commit`);
    open.push(async () => { ws.close(); });
    const events: EventEnvelope[] = [];
    ws.on("message", (data) => events.push(JSON.parse(String(data)) as EventEnvelope));
    await once(ws, "open");
    vi.spyOn(child.handles[0]!, "dispose").mockRejectedValue(new Error("pi would not shut down"));
    ws.send(JSON.stringify({ id: "commit-1", protocolVersion: PROTOCOL_VERSION, type: "commitRuntimeRelease", ...commitFor(approval) }));
    await vi.waitFor(() => expect(events.some((event) => event.type === "error" && event.commandId === "commit-1")).toBe(true));
    expect(events.find((event) => event.type === "error")).toMatchObject({ code: "runtime_release_failed" });
    await vi.waitFor(() => expect(replies).toEqual([false]));
    expect(events.some((event) => event.type === "ack" && event.commandId === "commit-1")).toBe(false);
  });
});

describe("commitRuntimeRelease rejections", () => {
  async function prepared(options: ChildOptions = {}) {
    const child = await startChild(options);
    await child.create();
    return { child, approval: await child.approve() };
  }

  function expectUntouched(child: Child) {
    expect(child.supervisor.get(SESSION_ID)?.asyncControl?.releasePrepared).toBeDefined();
    expect(child.supervisor.asyncControls.releaseCommitted(SESSION_ID)).toBe(false);
  }

  it.each([
    ["a release token that is not the stored one", { releaseToken: "someone-else" }, /token/],
    ["a runtime instance that is not the approval's", { runtimeInstanceId: "another-runtime" }, /runtime instance/],
    ["a daemon instance that is not the approval's", { daemonInstanceId: "another-daemon" }, /daemon instance/],
  ])("rejects %s and changes nothing", async (_name, override, message) => {
    const { child, approval } = await prepared();
    vi.spyOn(child.handles[0]!, "dispose");
    await expect(child.supervisor.commitRuntimeRelease(commitFor(approval, override))).rejects.toThrow(message);
    expectUntouched(child);
    expect(child.handles[0]!.dispose).not.toHaveBeenCalled();
    // The right request still goes through afterwards: a rejection fences nothing.
    await child.supervisor.commitRuntimeRelease(commitFor(approval));
  });

  it("rejects a session that is not archived and has no prepared release", async () => {
    const child = await startChild();
    await child.create();
    await expect(child.supervisor.commitRuntimeRelease({ sessionId: SESSION_ID, releaseToken: "t", daemonInstanceId: child.owner().daemonInstanceId, runtimeInstanceId: child.owner().runtimeInstanceId! })).rejects.toThrow(/archived/);
  });

  it("rejects when the runtime is no longer quiescent, and accepts once it is again", async () => {
    const { child, approval } = await prepared();
    child.handles[0]!.isStreaming = true;
    await expect(child.supervisor.commitRuntimeRelease(commitFor(approval))).rejects.toThrow(/execution, delivery or control obligations/);
    expectUntouched(child);
    child.handles[0]!.isStreaming = false;
    await child.supervisor.commitRuntimeRelease(commitFor(approval));
  });

  it("is rejected by a primary daemon, which owns no child session", async () => {
    const { child, approval } = await prepared({ childSessionId: undefined });
    await expect(child.supervisor.commitRuntimeRelease(commitFor(approval))).rejects.toThrow(/child daemon/);
    expectUntouched(child);
  });
});

describe("a child respawned for a restore", () => {
  it("rejects a replayed commit that carries the old daemon and runtime instance ids, and the restore completes", async () => {
    const first = await startChild({ resumable: true });
    await first.create();
    const approval = await first.approve();
    // The first child's process is gone (its writes are final); a respawned child loads the same store.
    await first.supervisor.drainWrites(5_000);
    const piSessionFilePath = join(first.root, "pi-session.jsonl");
    const stored = await first.store.loadReadOnly(SESSION_ID);
    await first.store.save({ ...stored!, piSessionFilePath });
    const second = await startChild({ root: first.root, resumable: true });
    expect(second.supervisor.get(SESSION_ID)?.asyncControl?.releasePrepared?.releaseToken).toBe(approval.releaseToken);
    expect(second.supervisor.asyncControls.daemonInstanceId).not.toBe(approval.daemonInstanceId);

    // The restore resumes a fresh runtime first; the replay arrives while the stored token is still there.
    const execute = second.supervisor.asyncControls.execute.bind(second.supervisor.asyncControls);
    let replayed = false;
    vi.spyOn(second.supervisor.asyncControls, "execute").mockImplementation(async (cancel) => {
      if (cancel.type === "cancelRuntimeRelease") {
        expect(second.supervisor.get(SESSION_ID)?.asyncControl?.releasePrepared?.releaseToken).toBe(approval.releaseToken);
        expect(second.owner().runtimeInstanceId).toBeDefined();
        expect(second.owner().runtimeInstanceId).not.toBe(approval.runtimeInstanceId);
        await expect(second.supervisor.commitRuntimeRelease(commitFor(approval))).rejects.toThrow(/daemon instance/);
        // Even with this daemon's own instance id, the old runtime's id does not match.
        await expect(second.supervisor.commitRuntimeRelease(commitFor(approval, { daemonInstanceId: second.supervisor.asyncControls.daemonInstanceId }))).rejects.toThrow(/daemon instance|runtime instance/);
        replayed = true;
      }
      return execute(cancel);
    });
    await second.supervisor.setSessionArchived(SESSION_ID, false);
    expect(replayed).toBe(true);
    expect(second.handles).toHaveLength(1);
    expect(second.handles[0]!.isStreaming).toBe(false);
    const restored = second.supervisor.get(SESSION_ID);
    expect(restored).toMatchObject({ archived: false });
    expect(restored?.asyncControl?.releasePrepared).toBeUndefined();
    // Still usable: the Pickle takes input again.
    await second.supervisor.followUp(SESSION_ID, "continue after the restore");
  });
});

describe("the write barrier", () => {
  it("waits for a write held back and reports false when it does not finish in time", async () => {
    const child = await startChild();
    await child.create();
    const release = holdWrites(child.store);
    const pending = child.supervisor.setNotifyMacOSOnCompletion(SESSION_ID, true);
    expect(await child.supervisor.drainWrites(30)).toBe(false);
    let finished = false;
    const drained = child.supervisor.drainWrites(5_000).then((done) => { finished = done; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(finished).toBe(false);
    release();
    await drained;
    await pending;
    expect(finished).toBe(true);
    expect((await child.store.loadReadOnly(SESSION_ID))?.notifyMacOSOnCompletion).toBe(true);
  });
});
