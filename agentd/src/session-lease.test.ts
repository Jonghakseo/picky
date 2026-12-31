/**
 * The primary daemon and a child session's write lease (docs/multi-platform-plan.md 6.5, step 2c-2b-2). A session with a
 * child home (`sessions/<id>/`) never gets a runtime in the primary; the primary remembers and reports it, writes it in place
 * while it holds the lease, stops writing while the Host has lent the lease to the running child, and reloads the session
 * from its file when the Host gives the lease back.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASYNC_RESTART_SUMMARY, hasQuiescentReleasedAsyncOwner } from "./domain/session-supervisor-projection-policy.js";
import { PROTOCOL_VERSION, type PickyAgentSession } from "./protocol.js";
import { AgentdServer } from "./server.js";
import { MockRuntime, type MockRuntimeSession } from "./runtime/mock-runtime.js";
import type { AgentRuntime, RuntimeCreateOptions, RuntimeSessionHandle } from "./runtime/types.js";
import { ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import type { SessionSupervisorOptions } from "./application/session-supervisor-options.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tmpRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "picky-session-lease-"));
  roots.push(root);
  return root;
}

function makeSession(overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = "2026-05-01T00:00:00.000Z";
  return {
    id: "child-1",
    revision: 0,
    title: "Child Pickle",
    status: "completed",
    cwd: "/tmp/project",
    createdAt: now,
    updatedAt: "2026-05-01T00:00:10.000Z",
    logs: ["Picky handoff: investigate", "pi session: /tmp/child.jsonl"],
    tools: [],
    artifacts: [],
    changedFiles: [],
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

/** Release evidence that `hasQuiescentReleasedAsyncOwner` accepts: an archived Pickle whose child was released. */
function releasedArchive(id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
  const session = makeSession({
    id, status: "completed", archived: true, archivedAt: "2026-05-01T00:00:05.000Z", asyncArchiveIntentId: "intent-1",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
    asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
    ...overrides,
  });
  expect(hasQuiescentReleasedAsyncOwner(session)).toBe(true);
  return session;
}

/** The child's own write: what a child daemon's scoped store does. */
async function childWrites(root: string, session: PickyAgentSession): Promise<void> {
  await new SessionStore(root, { scopeSessionId: session.id }).save(session);
}

async function readChildFile(root: string, id: string): Promise<PickyAgentSession> {
  return JSON.parse(await readFile(join(root, "sessions", id, `${id}.json`), "utf8")) as PickyAgentSession;
}

/** A runtime that records every resume: the primary must never make one for a child session. */
class RecordingRuntime implements AgentRuntime {
  readonly resumeCalls: Array<{ sessionFilePath: string; sessionId?: string }> = [];
  readonly handles: MockRuntimeSession[] = [];
  private readonly mock = new MockRuntime();

  create(prompt: Parameters<MockRuntime["create"]>[0], options?: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    return this.mock.create(prompt, options);
  }

  async resume(sessionFilePath: string, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    this.resumeCalls.push({ sessionFilePath, ...(options.sessionId ? { sessionId: options.sessionId } : {}) });
    const handle = await this.mock.prewarm(options);
    this.handles.push(handle as MockRuntimeSession);
    return handle;
  }
}

/** A store whose saves can be held back, to keep a write in flight. */
class GatedStore extends SessionStore {
  gate?: Promise<void>;
  override async save(session: PickyAgentSession): Promise<void> {
    await this.gate;
    await super.save(session);
  }
}

/** A WebSocket client of a real `AgentdServer` over the supervisor, collecting every event it receives. */
async function openWire(supervisor: SessionSupervisor): Promise<{ send(command: object): void; next(match: (event: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>; close(): Promise<void> }> {
  const server = new AgentdServer({ port: 0, token: "lease-test", supervisor });
  const port = await server.start();
  const socket = new WebSocket(`ws://127.0.0.1:${port}?token=lease-test`);
  const events: Record<string, unknown>[] = [];
  let cursor = 0;
  socket.on("message", (data) => events.push(JSON.parse(String(data)) as Record<string, unknown>));
  await once(socket, "open");
  return {
    send: (command) => socket.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...command })),
    next: async (match) => {
      await vi.waitFor(() => expect(events.slice(cursor).some(match)).toBe(true), { interval: 5, timeout: 2_000 });
      const index = events.findIndex((event, position) => position >= cursor && match(event));
      cursor = index + 1;
      return events[index] as Record<string, unknown>;
    },
    close: async () => { socket.close(); await server.stop(); },
  };
}

/** A primary the Host started: it was given the list of live children (empty here). */
async function startPrimary(root: string, store: SessionStore = new SessionStore(root), options: Partial<SessionSupervisorOptions> = {}): Promise<{ supervisor: SessionSupervisor; runtime: RecordingRuntime }> {
  const runtime = new RecordingRuntime();
  const supervisor = new SessionSupervisor(runtime, store, { liveChildSessionIds: new Set(), purgeStaleArchivedSessions: false, ...options });
  await supervisor.load();
  return { supervisor, runtime };
}

describe("the primary never runs a child session", () => {
  const ID = "child-1";
  const operations: Array<[string, (supervisor: SessionSupervisor) => Promise<unknown>]> = [
    ["a follow-up", (supervisor) => supervisor.followUp(ID, "continue")],
    ["a steer", (supervisor) => supervisor.steer(ID, "change course")],
    ["a model change", (supervisor) => supervisor.runtimeControls.setModel(ID, "mock", "opus-4-7")],
    ["a thinking-level change", (supervisor) => supervisor.runtimeControls.cycleThinkingLevel(ID)],
    ["a queue clear", (supervisor) => supervisor.clearQueue(ID, "all")],
    ["a scheduled message", (supervisor) => supervisor.scheduleMessage(ID, "later", 60_000)],
    ["the slash command list", (supervisor) => supervisor.listSlashCommands(ID)],
    ["the rewind targets", (supervisor) => supervisor.rewind.listTargets(ID)],
    ["a rewind", (supervisor) => supervisor.rewind.rewindToEntry(ID, "entry-1")],
    ["a terminal sync", (supervisor) => supervisor.syncTerminalSession(ID)],
    ["turning the terminal tail on", (supervisor) => supervisor.setTerminalSessionTailEnabled(ID, true)],
    ["a working folder recovery", (supervisor) => supervisor.recoverWorkingDirectory(ID)],
  ];

  async function seeded(): Promise<{ root: string; supervisor: SessionSupervisor; runtime: RecordingRuntime; before: string }> {
    const root = await tmpRoot();
    // A Pickle that ran in a child: an idle tracked one, which the old startup would resume, so every path has something to attach.
    await childWrites(root, makeSession({
      id: ID,
      asyncControl: { controlGeneration: 1, admissionState: "open", operations: [] },
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true },
    }));
    const { supervisor, runtime } = await startPrimary(root);
    await supervisor.drainWrites(2_000);
    return { root, supervisor, runtime, before: await readFile(join(root, "sessions", ID, `${ID}.json`), "utf8") };
  }

  it.each(operations)("refuses %s with its own error code, resumes nothing, and writes nothing", async (_name, operation) => {
    const { root, supervisor, runtime, before } = await seeded();
    await expect(operation(supervisor)).rejects.toMatchObject({ code: "session_runs_in_child" });
    await supervisor.drainWrites(2_000);
    expect(runtime.resumeCalls).toEqual([]);
    expect(await readFile(join(root, "sessions", ID, `${ID}.json`), "utf8")).toBe(before);
    expect(supervisor.runsInChild(ID)).toBe(true);
  });

  it("does not attach a detached owner for it (the async control context is a record and attaches nothing)", async () => {
    const { supervisor, runtime } = await seeded();
    await supervisor.asyncControls.attachDetachedOwner(ID, 50);
    expect(runtime.resumeCalls).toEqual([]);
    expect(supervisor.asyncControls.context(ID).runtimeInstanceId).toBeUndefined();
  });

  it("does not resume a released archive when it is restored; the restore needs a child", async () => {
    const root = await tmpRoot();
    await childWrites(root, releasedArchive("released-1"));
    const { supervisor, runtime } = await startPrimary(root);
    await expect(supervisor.setSessionArchived("released-1", false)).rejects.toMatchObject({ code: "session_runs_in_child" });
    expect(runtime.resumeCalls).toEqual([]);
    expect(supervisor.get("released-1")?.archived).toBe(true);
  });

  it("answers an extension answer 'expired' and an abort with success, because nothing runs here", async () => {
    const { supervisor } = await seeded();
    await expect(supervisor.answerExtensionUi(ID, "question-1", "yes")).rejects.toMatchObject({ code: "extension_ui_expired" });
    await expect(supervisor.abort(ID)).resolves.toMatchObject({ id: ID, status: "completed" });
    await expect(supervisor.abortResponse(ID)).resolves.toMatchObject({ id: ID, status: "completed" });
  });

  it("resumes nothing at startup for any kind of child session, and writes the guidance only for one that was mid-run", async () => {
    const root = await tmpRoot();
    // Every shape the old startup resumed: blocked with a Pi file, idle tracked, and mid-run (which becomes blocked first).
    await childWrites(root, makeSession({ id: "blocked-1", status: "blocked", lastSummary: "Waiting for you" }));
    await childWrites(root, makeSession({
      id: "idle-tracked",
      asyncControl: { controlGeneration: 1, admissionState: "open", operations: [] },
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true },
    }));
    await childWrites(root, makeSession({ id: "running-1", status: "running", lastSummary: "Still working" }));
    const { supervisor, runtime } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(runtime.resumeCalls).toEqual([]);
    expect(supervisor.get("blocked-1")).toMatchObject({ status: "blocked", lastSummary: "Waiting for you" });
    expect(supervisor.get("running-1")).toMatchObject({ status: "blocked", lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY });
    for (const id of ["blocked-1", "idle-tracked", "running-1"]) expect(supervisor.runsInChild(id), id).toBe(true);
    // Written in place; no flat copy.
    expect((await readChildFile(root, "running-1")).status).toBe("blocked");
    expect((await readdir(join(root, "sessions"))).sort()).toEqual(["blocked-1", "idle-tracked", "running-1"]);
  });

  // What a finished tracked child Pickle looks like after one app start without a runtime: its cycle and episode stay
  // settled, and the primary's saves recorded tracking as reconciling. The owner's restart recovery turned exactly this
  // into "Async owner restarted" and relied on reattaching a runtime to undo it; the primary no longer reattaches.
  function idleTrackedAfterAStart(id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
    return makeSession({
      id, finalAnswer: "The answer", lastSummary: "The answer",
      agentCycle: { cycleId: "cycle-1", runtimeInstanceId: "runtime-1", phase: "settled", controlGeneration: 1, outcome: "completed" },
      asyncControl: { controlGeneration: 1, admissionState: "closed", operations: [] },
      asyncWorkSummary: { tracking: "reconciling", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0,
        workRevision: 4, canReleaseRuntime: false, episode: { id: "cycle-1", settled: true, finalizedCycleId: "cycle-1", outcome: "completed" } },
      ...overrides,
    });
  }

  it("keeps a finished tracked child Pickle completed at startup, and a waiting one waiting, even after a start without a runtime", async () => {
    const root = await tmpRoot();
    await childWrites(root, idleTrackedAfterAStart("finished"));
    await childWrites(root, makeSession({ id: "waiting", status: "waiting_for_input", lastSummary: "Ready for instructions" }));
    const { supervisor, runtime } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(supervisor.get("finished")).toMatchObject({ status: "completed", lastSummary: "The answer" });
    expect(supervisor.get("waiting")).toMatchObject({ status: "waiting_for_input", lastSummary: "Ready for instructions" });
    expect((await readChildFile(root, "finished")).status).toBe("completed");
    expect((await readChildFile(root, "waiting")).status).toBe("waiting_for_input");
    expect(runtime.resumeCalls).toEqual([]);
  });

  it("returns a child Pickle an earlier start left on the restart placeholder to completed when nothing is owed", async () => {
    const root = await tmpRoot();
    await childWrites(root, idleTrackedAfterAStart("placeholder", { status: "blocked", lastSummary: ASYNC_RESTART_SUMMARY }));
    const { supervisor } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(supervisor.get("placeholder")).toMatchObject({ status: "completed" });
    expect(supervisor.get("placeholder")?.lastSummary).not.toBe(ASYNC_RESTART_SUMMARY);
    expect((await readChildFile(root, "placeholder")).status).toBe("completed");
  });

  it("still shows blocked with guidance a child Pickle whose last child left work in flight", async () => {
    const root = await tmpRoot();
    await childWrites(root, idleTrackedAfterAStart("owes-delivery", {
      completionTickets: [{ sessionId: "owes-delivery", piSessionId: "pi-1", runtimeInstanceId: "runtime-1", providerId: "bash-async", providerInstanceId: "p-1",
        completionId: "c-1", rootTaskId: "t-1", target: "model", state: "pending", controlGeneration: 1, cycleId: "cycle-1" }],
    }));
    await childWrites(root, makeSession({ id: "asked", status: "waiting_for_input",
      pendingExtensionUiRequest: { id: "question-1", sessionId: "asked", method: "select", title: "Pick one", options: ["a", "b"], createdAt: "2026-05-01T00:00:09.000Z" } }));
    const { supervisor, runtime } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(supervisor.get("owes-delivery")).toMatchObject({ status: "blocked", lastSummary: ASYNC_RESTART_SUMMARY });
    expect(supervisor.get("asked")).toMatchObject({ status: "blocked", lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY });
    expect(runtime.resumeCalls).toEqual([]);
  });

  // The subagent list is a display mirror. Its `running` record can outlive the run (a run that outlived a resource reload,
  // a run number reused after a runtime replacement), and the real work is in the async task records.
  const staleRunningRecord = { runId: 7, agent: "worker", task: "Check the build", status: "running" as const, startedAt: "2026-05-01T00:00:01.000Z" };
  const settledSubagentTask = {
    sessionId: "x", piSessionId: "pi-1", runtimeInstanceId: "runtime-1", providerId: "subagent", providerInstanceId: "p-1",
    taskId: "task-7", rootTaskId: "task-7", kind: "subagent", title: "worker", execution: "succeeded" as const, presence: "settled" as const,
    registration: "spawned" as const, providerRevision: 1, controlGeneration: 1,
    createdAt: "2026-05-01T00:00:01.000Z", updatedAt: "2026-05-01T00:00:05.000Z",
  };

  it("keeps a finished child Pickle completed when only a subagent display record still says running", async () => {
    const root = await tmpRoot();
    await childWrites(root, idleTrackedAfterAStart("stale-record", {
      subagentRuns: [staleRunningRecord],
      asyncTasks: [{ ...settledSubagentTask, sessionId: "stale-record" }],
    }));
    const { supervisor } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(supervisor.get("stale-record")).toMatchObject({ status: "completed", lastSummary: "The answer" });
    expect((await readChildFile(root, "stale-record")).status).toBe("completed");
    // The record that no longer has a run behind it stops showing a running subagent.
    expect(supervisor.get("stale-record")?.subagentRuns?.map((run) => run.status)).toEqual(["error"]);
  });

  it("still shows blocked a child Pickle with a running subagent record and an async task still in flight", async () => {
    const root = await tmpRoot();
    await childWrites(root, idleTrackedAfterAStart("live-subagent", {
      subagentRuns: [staleRunningRecord],
      asyncTasks: [{ ...settledSubagentTask, sessionId: "live-subagent", execution: "running", presence: "active" }],
    }));
    const { supervisor } = await startPrimary(root);
    await supervisor.drainWrites(2_000);

    expect(supervisor.get("live-subagent")).toMatchObject({ status: "blocked", lastSummary: ASYNC_RESTART_SUMMARY });
  });

  it("still runs a session that has no child home itself, in a primary no Host started", async () => {
    const root = await tmpRoot();
    await new SessionStore(root).save(makeSession({ id: "flat-1", status: "blocked" }));
    const runtime = new RecordingRuntime();
    const supervisor = new SessionSupervisor(runtime, new SessionStore(root), { purgeStaleArchivedSessions: false });
    await supervisor.load();
    expect(supervisor.runsInChild("flat-1")).toBe(false);
    await supervisor.followUp("flat-1", "continue");
    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/child.jsonl", sessionId: "flat-1" }]);
    await supervisor.drainWrites(2_000);
  });

  it("does no background work for it: no title read from Pi", async () => {
    const root = await tmpRoot();
    const piFile = join(root, "pi-session.jsonl");
    await writeFile(piFile, `${JSON.stringify({ type: "session_info", name: "A name from Pi" })}\n`);
    await childWrites(root, makeSession({ id: "titled-1", title: "Picky title", logs: ["Picky handoff: investigate", `pi session: ${piFile}`] }));
    const { supervisor } = await startPrimary(root);
    await supervisor.drainWrites(2_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(supervisor.get("titled-1")?.title).toBe("Picky title");
  });
});

describe("lendSessionLease", () => {
  const ID = "child-1";

  it("finishes the writes it has queued, then refuses every write for the session while still reporting it", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const store = new GatedStore(root);
    const { supervisor } = await startPrimary(root, store);
    const snapshots: string[] = [];
    supervisor.on("sessionProjectionSnapshot", (session: PickyAgentSession) => snapshots.push(session.id));

    let release!: () => void;
    store.gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = supervisor.setNotifyMainOnCompletion(ID, true);
    let lent = false;
    const lend = supervisor.lendSessionLease(ID).then(() => { lent = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The queued write has not reached the disk, so the lease is not lent yet.
    expect(lent).toBe(false);

    release();
    await Promise.all([queued, lend]);
    expect((await readChildFile(root, ID)).notifyMainOnCompletion).toBe(true);

    // Every kind of write refuses now: a commit, a rename, an archive, a metadata write, a delete.
    const before = await readFile(join(root, "sessions", ID, `${ID}.json`), "utf8");
    await expect(supervisor.setNotifyMainOnCompletion(ID, false)).rejects.toMatchObject({ code: "session_lease_lent" });
    await expect(supervisor.renamePickleSession(ID, "Renamed")).rejects.toMatchObject({ code: "session_lease_lent" });
    await expect(supervisor.setSessionArchived(ID, true)).rejects.toMatchObject({ code: "session_lease_lent" });
    await expect(supervisor.markSessionRead(ID)).resolves.toBeUndefined();
    await expect(supervisor.deleteSession(ID)).rejects.toThrow();
    expect(await readFile(join(root, "sessions", ID, `${ID}.json`), "utf8")).toBe(before);

    // It still remembers and reports the session.
    expect(supervisor.get(ID)?.title).toBe("Child Pickle");
    expect(supervisor.list().map((session) => session.id)).toEqual([ID]);
    const reported: string[] = [];
    await supervisor.withSessionProjectionBarrier(ID, async ({ session }) => { reported.push(session.id); });
    expect(reported).toEqual([ID]);
    expect(snapshots).toEqual([]);
  });

  it("lends a session it does not know (a child created it after the primary started) and is idempotent", async () => {
    const root = await tmpRoot();
    const { supervisor } = await startPrimary(root);
    await childWrites(root, makeSession({ id: "new-child" }));
    expect(supervisor.get("new-child")).toBeUndefined();
    await supervisor.lendSessionLease("new-child");
    await supervisor.lendSessionLease("new-child");
  });

  it("still runs a flat session that is not a Pickle (a routed task) itself, in a primary the Host started", async () => {
    const root = await tmpRoot();
    // No Pickle marker, so the Host-started primary's migration leaves it flat and nothing makes it a child session.
    await new SessionStore(root).save(makeSession({ id: "flat-1", status: "blocked", logs: ["pi session: /tmp/flat.jsonl"] }));
    const { supervisor, runtime } = await startPrimary(root);

    expect(supervisor.runsInChild("flat-1")).toBe(false);
    await supervisor.followUp("flat-1", "continue");

    expect(runtime.resumeCalls).toEqual([{ sessionFilePath: "/tmp/flat.jsonl", sessionId: "flat-1" }]);
    expect(existsSync(join(root, "sessions", "flat-1.json"))).toBe(true);
    await supervisor.drainWrites(2_000);
  });

  it("refuses a session that is not a child session, and a primary the Host did not start", async () => {
    const root = await tmpRoot();
    // Not a Pickle (no marker log), so the Host-started primary's migration leaves it flat.
    await new SessionStore(root).save(makeSession({ id: "flat-1", logs: ["pi session: /tmp/flat.jsonl"] }));
    const { supervisor } = await startPrimary(root);
    await expect(supervisor.lendSessionLease("flat-1")).rejects.toThrow(/not a child session/);

    const notHosted = new SessionSupervisor(new RecordingRuntime(), new SessionStore(root), { purgeStaleArchivedSessions: false });
    await notHosted.load();
    await expect(notHosted.lendSessionLease("flat-1")).rejects.toThrow(/Host started/);
    await expect(notHosted.returnSessionLease("flat-1")).rejects.toThrow(/Host started/);
  });

  it("is refused by a child daemon: only the primary has leases to lend", async () => {
    const root = await tmpRoot();
    const childSupervisor = new SessionSupervisor(new RecordingRuntime(), new SessionStore(root, { scopeSessionId: ID }), { childSessionId: ID, liveChildSessionIds: new Set() });
    await expect(childSupervisor.lendSessionLease(ID)).rejects.toThrow(/primary daemon/);
  });
});

describe("a Pickle pinned under a Host", () => {
  const pinContext = { id: "context-pin", source: "cli" as const, capturedAt: "2026-10-22T00:00:00.000Z", transcript: "Finished the report", cwd: "/tmp/project", screenshots: [], inkMarks: [], warnings: [] };

  it("is written into a child home from its first write, gets no runtime, and its lease can be lent and returned like any idle child Pickle's", async () => {
    const root = await tmpRoot();
    const { supervisor, runtime } = await startPrimary(root);

    const pinned = await supervisor.pinPickleSession(pinContext, "Report");

    expect(existsSync(join(root, "sessions", pinned.id, `${pinned.id}.json`))).toBe(true);
    expect(existsSync(join(root, "sessions", `${pinned.id}.json`))).toBe(false);
    expect(supervisor.runsInChild(pinned.id)).toBe(true);
    // The primary runs nothing for it: a runtime command is refused here, so the Host sends it to a child.
    await expect(supervisor.followUp(pinned.id, "continue")).rejects.toMatchObject({ code: "session_runs_in_child" });
    expect(runtime.resumeCalls).toEqual([]);

    // The first runtime command lends the lease: from then on every write is refused, and the file is the child's alone.
    await supervisor.lendSessionLease(pinned.id);
    const before = await readFile(join(root, "sessions", pinned.id, `${pinned.id}.json`), "utf8");
    await expect(supervisor.setNotifyMainOnCompletion(pinned.id, true)).rejects.toMatchObject({ code: "session_lease_lent" });
    expect(await readFile(join(root, "sessions", pinned.id, `${pinned.id}.json`), "utf8")).toBe(before);
    await supervisor.returnSessionLease(pinned.id);
    await supervisor.setNotifyMainOnCompletion(pinned.id, true);
    expect((await readChildFile(root, pinned.id)).notifyMainOnCompletion).toBe(true);
  });

  it("is a flat session in a primary no Host started, where nothing could lend it to a child", async () => {
    const root = await tmpRoot();
    const supervisor = new SessionSupervisor(new RecordingRuntime(), new SessionStore(root), { purgeStaleArchivedSessions: false });
    await supervisor.load();

    const pinned = await supervisor.pinPickleSession(pinContext, "Report");

    expect(existsSync(join(root, "sessions", `${pinned.id}.json`))).toBe(true);
    expect(existsSync(join(root, "sessions", pinned.id))).toBe(false);
    expect(supervisor.runsInChild(pinned.id)).toBe(false);
  });
});

describe("returnSessionLease", () => {
  const ID = "child-1";

  it("reloads what the child wrote, takes the write lease back, and publishes one snapshot and no transaction", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const { supervisor } = await startPrimary(root);
    await supervisor.lendSessionLease(ID);
    // The child ran: new title, new status, more conversation, a higher revision.
    await childWrites(root, makeSession({ title: "Renamed by the child", status: "completed", revision: 9, lastSummary: "Finished the task", finalAnswer: "Done", updatedAt: "2026-05-01T00:05:00.000Z" }));
    const published: Array<{ kind: string; title?: string; revision?: number }> = [];
    supervisor.on("sessionProjectionSnapshot", (session: PickyAgentSession) => published.push({ kind: "snapshot", title: session.title, revision: session.revision }));
    supervisor.on("sessionProjectionTransaction", () => published.push({ kind: "transaction" }));

    await supervisor.returnSessionLease(ID);

    expect(supervisor.get(ID)).toMatchObject({ title: "Renamed by the child", lastSummary: "Finished the task", revision: 9 });
    expect(published).toEqual([{ kind: "snapshot", title: "Renamed by the child", revision: 9 }]);
    // The lease is back: the primary writes in place again.
    await supervisor.setNotifyMainOnCompletion(ID, true);
    expect((await readChildFile(root, ID)).notifyMainOnCompletion).toBe(true);
    expect((await readdir(join(root, "sessions"))).sort()).toEqual([ID]);
  });

  it("takes in a session it never knew with everything startup gives a session: Pickle marker, journal, notification defaults", async () => {
    const root = await tmpRoot();
    const { supervisor } = await startPrimary(root);
    const messages = [
      { id: "m1", kind: "user_text" as const, createdAt: "2026-05-01T00:00:01.000Z", text: "first request" },
      { id: "m2", kind: "agent_text" as const, createdAt: "2026-05-01T00:00:02.000Z", text: "first reply" },
    ];
    await childWrites(root, makeSession({ id: "new-child", messages }));
    expect(supervisor.get("new-child")).toBeUndefined();
    // Deleting it now must not look like success: its folder is on disk and this process does not know it.
    await expect(supervisor.deleteSession("new-child")).rejects.toThrow(/Unknown session/);

    await supervisor.returnSessionLease("new-child");

    expect(supervisor.get("new-child")?.messages?.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(supervisor.isPickleSession("new-child")).toBe(true);
    expect(supervisor.listPickleSessions().map((session) => session.id)).toEqual(["new-child"]);
    expect(supervisor.runsInChild("new-child")).toBe(true);
    // The notification toggles work (they fail with "Session is not a Pickle" without the marker) and keep the conversation.
    await supervisor.setNotifyMainOnCompletion("new-child", true);
    const stored = await readChildFile(root, "new-child");
    expect(stored).toMatchObject({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
    expect(stored.messages?.map((message) => message.id)).toEqual(["m1", "m2"]);
  });

  it("writes the blocked state and guidance, in place, for a session the file shows mid-run, and keeps its conversation", async () => {
    const root = await tmpRoot();
    const { supervisor } = await startPrimary(root);
    const question = { id: "q1", sessionId: "crashed", method: "askUserQuestion" as const, title: "Which one?", questions: [], createdAt: "2026-05-01T00:00:03.000Z" };
    await childWrites(root, makeSession({
      id: "crashed",
      status: "running",
      lastSummary: "Working",
      pendingExtensionUiRequest: question,
      tools: [{ toolCallId: "tool-1", name: "bash", status: "running", startedAt: "2026-05-01T00:00:05.000Z" }],
      queuedFollowUps: [{ text: "queued in the dead child", enqueuedAt: "2026-05-01T00:00:06.000Z" }],
      messages: [
        { id: "m1", kind: "user_text", createdAt: "2026-05-01T00:00:01.000Z", text: "do the thing" },
        { id: "q1", kind: "agent_question", createdAt: "2026-05-01T00:00:03.000Z", question },
      ],
    }));

    await supervisor.returnSessionLease("crashed");
    await supervisor.drainWrites(2_000);

    const stored = await readChildFile(root, "crashed");
    expect(stored).toMatchObject({ status: "blocked", lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, queuedFollowUps: [] });
    expect(stored.pendingExtensionUiRequest).toBeUndefined();
    expect(stored.logs).not.toContain(ORPHANED_CHILD_SESSION_RECOVERY_LOG);
    expect(stored.tools[0]).toMatchObject({ status: "failed" });
    // The journal was hydrated before the recovery: the question is marked cancelled and the first message is still there.
    expect(stored.messages?.map((message) => message.id)).toEqual(["m1", "q1"]);
    expect(stored.messages?.find((message) => message.id === "q1")?.cancelledAt).toBeDefined();
  });

  it("applies no recovery to a released archive and leaves its evidence intact, so a restore can still resume it", async () => {
    const root = await tmpRoot();
    await childWrites(root, releasedArchive("released-1"));
    const { supervisor } = await startPrimary(root);
    await supervisor.lendSessionLease("released-1");
    const before = await readChildFile(root, "released-1");

    await supervisor.returnSessionLease("released-1");
    await supervisor.drainWrites(2_000);

    const after = await readChildFile(root, "released-1");
    expect(hasQuiescentReleasedAsyncOwner(after)).toBe(true);
    expect(after.asyncControl?.releasePrepared).toEqual(before.asyncControl?.releasePrepared);
    expect(after).toMatchObject({ status: "completed", archived: true });
    expect(after.lastSummary).toBe(before.lastSummary);
    expect(after.asyncControlJournal).toEqual(before.asyncControlJournal);
    expect(supervisor.get("released-1")?.asyncWorkSummary).toEqual(before.asyncWorkSummary);
  });

  it("forgets a session whose file is gone, and removes the folder left without it", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession({ archived: true, archivedAt: "2026-05-01T00:00:05.000Z" }));
    const { supervisor } = await startPrimary(root);
    await supervisor.lendSessionLease(ID);
    // A deletion cut short after the file, or one by a child of an earlier build, which left its folder.
    await rm(join(root, "sessions", ID, `${ID}.json`));
    expect(existsSync(join(root, "sessions", ID))).toBe(true);

    await supervisor.returnSessionLease(ID);

    expect(supervisor.get(ID)).toBeUndefined();
    expect(supervisor.runsInChild(ID)).toBe(false);
    expect(supervisor.list()).toEqual([]);
    expect(existsSync(join(root, "sessions", ID))).toBe(false);
  });

  it.each([
    ["is not JSON", "{ this is not json"],
    ["is JSON the session schema rejects", JSON.stringify({ id: ID, status: 42 })],
  ])("keeps the folder and the quarantined copy when the child's file %s, forgets the session, and takes the lease back", async (_name, bytes) => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const store = new SessionStore(root);
    const { supervisor } = await startPrimary(root, store);
    await supervisor.lendSessionLease(ID);
    await writeFile(join(root, "sessions", ID, `${ID}.json`), bytes);
    // What else the child left in its folder stays too.
    await writeFile(join(root, "sessions", ID, "notes.txt"), "kept");

    await supervisor.returnSessionLease(ID);

    const kept = (await readdir(join(root, "sessions", ID))).sort();
    const quarantined = kept.filter((name) => name.startsWith(`${ID}.json.corrupt-`));
    expect(quarantined).toHaveLength(1);
    expect(kept).toContain("notes.txt");
    expect(await readFile(join(root, "sessions", ID, quarantined[0] as string), "utf8")).toBe(bytes);
    // Like startup: the unreadable session is not in memory, and the lease is not lent any more.
    expect(supervisor.get(ID)).toBeUndefined();
    expect(supervisor.list()).toEqual([]);
    expect(store.isLent(ID)).toBe(false);

    // A later return (the Host retries, or reconciles after a restart) finds only the quarantined copy and deletes nothing.
    await supervisor.returnSessionLease(ID);
    expect((await readdir(join(root, "sessions", ID))).sort()).toEqual(kept);
  });

  it("keeps the folder when only a quarantined copy of the child's file is left, as a child's own startup leaves it", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const { supervisor } = await startPrimary(root);
    await supervisor.lendSessionLease(ID);
    const file = join(root, "sessions", ID, `${ID}.json`);
    await writeFile(`${file}.corrupt-1790000000000`, "{ broken");
    await rm(file);

    await supervisor.returnSessionLease(ID);

    expect(existsSync(`${file}.corrupt-1790000000000`)).toBe(true);
    expect(supervisor.get(ID)).toBeUndefined();
  });

  it("is a cheap success for a session that is not lent and that it already holds: nothing is reloaded", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const { supervisor } = await startPrimary(root);
    const published: string[] = [];
    supervisor.on("sessionProjectionSnapshot", (session: PickyAgentSession) => published.push(session.id));
    // Something wrote the file behind the primary's back: a return for a lease that was never lent must not pull it in.
    await childWrites(root, makeSession({ title: "Written elsewhere" }));

    await supervisor.returnSessionLease(ID);

    expect(supervisor.get(ID)?.title).toBe("Child Pickle");
    expect(published).toEqual([]);
  });

  it("takes the lease back first: a session whose folder is gone leaves no stale lend behind", async () => {
    const root = await tmpRoot();
    // The primary did not know this session when it started: a child created it, then it was lent and its folder removed.
    const store = new SessionStore(root);
    const { supervisor } = await startPrimary(root, store);
    await childWrites(root, makeSession({ id: "new-child" }));
    await supervisor.lendSessionLease("new-child");
    expect(store.isLent("new-child")).toBe(true);
    await rm(join(root, "sessions", "new-child"), { recursive: true });

    await supervisor.returnSessionLease("new-child");

    expect(store.isLent("new-child")).toBe(false);
    expect(supervisor.lentSessionLeases()).toEqual([]);
  });

  it("is idempotent, and does nothing for a session that is not a child session", async () => {
    const root = await tmpRoot();
    await new SessionStore(root).save(makeSession({ id: "flat-1", title: "Flat", logs: ["pi session: /tmp/flat.jsonl"] }));
    await childWrites(root, makeSession());
    const { supervisor } = await startPrimary(root);

    await supervisor.returnSessionLease(ID);
    await supervisor.returnSessionLease(ID);
    await supervisor.returnSessionLease("flat-1");
    await supervisor.returnSessionLease("never-existed");

    expect(supervisor.get(ID)?.title).toBe("Child Pickle");
    expect(supervisor.get("flat-1")?.title).toBe("Flat");
    expect(existsSync(join(root, "sessions", "flat-1.json"))).toBe(true);
  });
});

describe("the lent sessions", () => {
  it("lists what is lent and not yet returned, so a restarted Host can give back what no child holds", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession({ id: "a" }));
    await childWrites(root, makeSession({ id: "b" }));
    const { supervisor } = await startPrimary(root);
    expect(supervisor.lentSessionLeases()).toEqual([]);

    await supervisor.lendSessionLease("a");
    await supervisor.lendSessionLease("b");
    expect(supervisor.lentSessionLeases().sort()).toEqual(["a", "b"]);

    await supervisor.returnSessionLease("a");
    expect(supervisor.lentSessionLeases()).toEqual(["b"]);
  });

  it("answers the Host's list over the wire with the sessions it has lent", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession({ id: "a" }));
    const { supervisor } = await startPrimary(root);
    await supervisor.lendSessionLease("a");
    const wire = await openWire(supervisor);
    try {
      wire.send({ id: "list-1", type: "listLentSessionLeases" });
      const reply = await wire.next((event) => event.type === "lentSessionLeases");
      expect(reply).toMatchObject({ type: "lentSessionLeases", requestId: "list-1", sessionIds: ["a"] });
      await wire.next((event) => event.type === "ack" && event.commandId === "list-1");
    } finally {
      await wire.close();
    }
  });
});

describe("a stop of a Pickle that runs in its child daemon", () => {
  it("answers the app's stop of a tracked Pickle with an error at once, so the app does not wait for an owner result until it times out", async () => {
    const root = await tmpRoot();
    await childWrites(root, releasedArchive("released-1"));
    const { supervisor } = await startPrimary(root);
    const wire = await openWire(supervisor);
    try {
      wire.send({ id: "stop-1", type: "abort", sessionId: "released-1" });
      const reply = await wire.next((event) => event.type === "error" || event.type === "ack" || event.type === "asyncTaskCommandResult");
      expect(reply).toMatchObject({ type: "error", code: "nothing_to_stop", commandId: "stop-1" });
    } finally {
      await wire.close();
    }
  });

  it("only acknowledges a stop of an untracked Pickle and a response-only stop, which wait for nothing but the ack", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession({ id: "plain" }));
    await childWrites(root, releasedArchive("released-1"));
    const { supervisor } = await startPrimary(root);
    const wire = await openWire(supervisor);
    try {
      wire.send({ id: "stop-plain", type: "abort", sessionId: "plain" });
      expect(await wire.next((event) => event.type === "ack" || event.type === "error")).toMatchObject({ type: "ack", commandId: "stop-plain" });
      wire.send({ id: "stop-response", type: "abort", sessionId: "released-1", scope: "response" });
      expect(await wire.next((event) => event.type === "ack" || event.type === "error")).toMatchObject({ type: "ack", commandId: "stop-response" });
    } finally {
      await wire.close();
    }
  });
});

describe("what a lease holder does with a record command", () => {
  const ID = "child-1";

  it("deletes a released child Pickle with its folder and its backups", async () => {
    const root = await tmpRoot();
    await childWrites(root, releasedArchive("released-1"));
    // A backup the 2c-2b-1 consolidation made of an old flat copy.
    const backups = join(root, "backups", "sessions-pre-2c-2026-10-22");
    await mkdir(backups, { recursive: true });
    await writeFile(join(backups, "released-1.json"), "{}");
    const { supervisor } = await startPrimary(root);

    await supervisor.deleteSession("released-1");

    expect(supervisor.get("released-1")).toBeUndefined();
    expect(existsSync(join(root, "sessions", "released-1"))).toBe(false);
    expect(existsSync(join(backups, "released-1.json"))).toBe(false);
  });

  it("renames live through its own commit chain, and the rename does not arm the stored-write guard", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession());
    const { supervisor } = await startPrimary(root);

    const renamed = await supervisor.renamePickleSession(ID, "A new name");
    await supervisor.renamePickleSession(ID, "Another name");
    await supervisor.setNotifyMainOnCompletion(ID, true);

    expect(renamed.title).toBe("A new name");
    expect(await readChildFile(root, ID)).toMatchObject({ title: "Another name", notifyMainOnCompletion: true });
    await expect(supervisor.renamePickleSession("unknown", "x")).rejects.toThrow(/Unknown Pickle/);
  });

  it("builds a duplicate from the session file, also for a session it does not know, and runs the copy itself", async () => {
    const root = await tmpRoot();
    const piFile = join(root, "child.jsonl");
    await writeFile(piFile, `${JSON.stringify({ type: "session", id: "pi-1", cwd: "/tmp/project" })}\n${JSON.stringify({ type: "message", id: "e1" })}\n`);
    const { supervisor, runtime } = await startPrimary(root);
    await childWrites(root, makeSession({ id: "running-child", status: "running", logs: ["Picky handoff: investigate", `pi session: ${piFile}`] }));
    expect(supervisor.get("running-child")).toBeUndefined();

    const copy = await supervisor.duplicatePickleSession("running-child");

    expect(copy.id).not.toBe("running-child");
    expect(copy.title).toBe("Child Pickle");
    expect(runtime.resumeCalls).toHaveLength(1);
    expect(runtime.resumeCalls[0]?.sessionId).toBe(copy.id);
    // The copy is the primary's own Pickle (flat), not a child session.
    expect(supervisor.runsInChild(copy.id)).toBe(false);
    expect(existsSync(join(root, "sessions", `${copy.id}.json`))).toBe(true);
    // The source is untouched.
    expect((await readChildFile(root, "running-child")).status).toBe("running");
  });

  it.each(["child home", "flat file"])("lets a child build the copy of another Pickle from that Pickle's stored record (%s), writing only its own session", async (home) => {
    const root = await tmpRoot();
    const piFile = join(root, "source.jsonl");
    await writeFile(piFile, `${JSON.stringify({ type: "session", id: "pi-1", cwd: "/tmp/project" })}\n${JSON.stringify({ type: "message", id: "e1" })}\n`);
    const source = makeSession({ id: "source", status: "completed", logs: ["Picky handoff: investigate", `pi session: ${piFile}`] });
    if (home === "child home") await childWrites(root, source);
    else await new SessionStore(root).save(source);
    const runtime = new RecordingRuntime();
    const copySupervisor = new SessionSupervisor(runtime, new SessionStore(root, { scopeSessionId: "copy" }), { childSessionId: "copy", sessionIdFactory: () => "copy" });
    await copySupervisor.load();

    const copy = await copySupervisor.duplicatePickleSession("source");

    expect(copy.id).toBe("copy");
    expect(copy.title).toBe("Child Pickle");
    expect(runtime.resumeCalls).toMatchObject([{ sessionId: "copy" }]);
    // The copy lives in its own child home; the source's record and the flat layout are untouched.
    expect(existsSync(join(root, "sessions", "copy", "copy.json"))).toBe(true);
    expect(existsSync(join(root, "sessions", "copy.json"))).toBe(false);
    expect((await new SessionStore(root).loadReadOnly("source"))?.status).toBe("completed");
    expect(copySupervisor.get("source")).toBeUndefined();
  });
});

/**
 * A completion is announced once, when the work ends. Loading a session that is already settled (a daemon start, a lease taken
 * back from a child, a child loading its own session) is not a completion: the run that finished it announced it, and the app
 * that would receive it again may have been relaunched and forgotten (docs/multi-platform-plan.md 6.7, step 2g, G1).
 */
describe("a restored Pickle's completion", () => {
  const ID = "done-1";

  /** A tracked Pickle that finished and whose episode settled, with both notify flags on. */
  function settledAndNotifying(id: string = ID): PickyAgentSession {
    return makeSession({
      id, notifyMainOnCompletion: true, notifyMacOSOnCompletion: true, finalAnswer: "The answer", lastSummary: "The answer",
      agentCycle: { cycleId: "cycle-1", runtimeInstanceId: "runtime-1", phase: "settled", controlGeneration: 1, outcome: "completed" },
      asyncControl: { controlGeneration: 1, admissionState: "closed", operations: [] },
      asyncWorkSummary: { tracking: "reconciling", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0,
        workRevision: 4, canReleaseRuntime: false, episode: { id: "cycle-1", settled: true, finalizedCycleId: "cycle-1", outcome: "completed" } },
    });
  }

  function forwarding(): { forwarded: string[]; options: Partial<SessionSupervisorOptions> } {
    const forwarded: string[] = [];
    return { forwarded, options: { forwardPickleCompletionToPrimary: async (request) => { forwarded.push(request.completionId); } } };
  }

  it("is not announced again when the primary starts, and the Pickle stays completed", async () => {
    const root = await tmpRoot();
    await childWrites(root, settledAndNotifying());
    const { forwarded, options } = forwarding();

    const { supervisor } = await startPrimary(root, undefined, options);
    await supervisor.drainWrites(2_000);
    await new Promise((done) => setTimeout(done, 50));

    expect(forwarded).toEqual([]);
    expect(supervisor.get(ID)).toMatchObject({ status: "completed", lastSummary: "The answer" });
  });

  it("is not announced when the Host gives the lease back, whether or not the primary knew the Pickle", async () => {
    const root = await tmpRoot();
    const { forwarded, options } = forwarding();
    const { supervisor } = await startPrimary(root, undefined, options);
    // The child finished two Pickles (and announced them itself); one is new to the primary.
    await childWrites(root, settledAndNotifying("unknown-to-primary"));
    await supervisor.returnSessionLease("unknown-to-primary");
    await childWrites(root, makeSession({ id: "known-to-primary", status: "waiting_for_input" }));
    await supervisor.returnSessionLease("known-to-primary");
    await supervisor.lendSessionLease("known-to-primary");
    await childWrites(root, settledAndNotifying("known-to-primary"));
    await supervisor.returnSessionLease("known-to-primary");
    await supervisor.drainWrites(2_000);
    await new Promise((done) => setTimeout(done, 50));

    expect(forwarded).toEqual([]);
    expect(supervisor.get("unknown-to-primary")?.status).toBe("completed");
    expect(supervisor.get("known-to-primary")?.status).toBe("completed");
  });

  it("is not announced when a child daemon loads its own session", async () => {
    const root = await tmpRoot();
    await childWrites(root, settledAndNotifying());
    const { forwarded, options } = forwarding();
    const childSupervisor = new SessionSupervisor(new RecordingRuntime(), new SessionStore(root, { scopeSessionId: ID }), { childSessionId: ID, liveChildSessionIds: new Set(), ...options });

    await childSupervisor.load();
    await childSupervisor.drainWrites(2_000);
    await new Promise((done) => setTimeout(done, 50));

    expect(forwarded).toEqual([]);
  });

  it("is announced once when the work really finishes after a restart", async () => {
    const root = await tmpRoot();
    await childWrites(root, makeSession({ id: ID, status: "waiting_for_input", notifyMainOnCompletion: true }));
    const { forwarded, options } = forwarding();
    const runtime = new RecordingRuntime();
    const childSupervisor = new SessionSupervisor(runtime, new SessionStore(root, { scopeSessionId: ID }), { childSessionId: ID, liveChildSessionIds: new Set(), ...options });
    await childSupervisor.load();
    expect(forwarded).toEqual([]);

    await childSupervisor.followUp(ID, "one more check");
    runtime.handles.at(-1)?.emit({ type: "status", status: "completed", summary: "Checked again" });

    await vi.waitFor(() => expect(forwarded).toHaveLength(1), { timeout: 5_000 });
    await new Promise((done) => setTimeout(done, 100));
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatch(new RegExp(`^${ID}:`));
  });

  it("is not announced for a duplicate of a settled Pickle either", async () => {
    const root = await tmpRoot();
    const piFile = join(root, "source.jsonl");
    await writeFile(piFile, `${JSON.stringify({ type: "session", id: "pi-1", cwd: "/tmp/project" })}\n${JSON.stringify({ type: "message", id: "e1" })}\n`);
    await childWrites(root, { ...settledAndNotifying("source"), logs: ["Picky handoff: investigate", `pi session: ${piFile}`] });
    const { forwarded, options } = forwarding();
    const copySupervisor = new SessionSupervisor(new RecordingRuntime(), new SessionStore(root, { scopeSessionId: "copy" }), { childSessionId: "copy", sessionIdFactory: () => "copy", liveChildSessionIds: new Set(), ...options });
    await copySupervisor.load();

    await copySupervisor.duplicatePickleSession("source");
    await copySupervisor.drainWrites(2_000);
    await new Promise((done) => setTimeout(done, 50));

    expect(forwarded).toEqual([]);
  });
});
