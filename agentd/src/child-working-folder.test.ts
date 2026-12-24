/**
 * A child daemon whose Pickle's working folder was deleted. The child never recreates the folder on its own: a view, a warm
 * hint, or a follow-up leaves the disk alone, input is refused with `workingDirectoryMissing`, and the user's recovery works
 * in the child as it does in the primary. Only an explicit restore of an archived Pickle that must start a fresh runtime
 * recreates the folder, with the recovery's notice (field evidence 2026-10-23: a child's startup made two deleted worktrees
 * again as empty directories).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fallbackProcessCwd } from "./process-cwd.js";
import type { PickyAgentSession } from "./protocol.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import type { AgentRuntime, RuntimeCreateOptions, RuntimeSessionHandle } from "./runtime/types.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const ID = "session-child";
const roots: string[] = [];
const supervisors: SessionSupervisor[] = [];
afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.drainWrites(2_000)));
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** The Pickle's own record, as its child finds it: a Pickle that was idle when its child went away. */
function pickle(cwd: string, piSessionFilePath: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = "2026-05-01T00:00:00.000Z";
  return {
    id: ID, revision: 0, title: "Child Pickle", status: "completed", cwd, createdAt: now, updatedAt: now,
    logs: ["manual pickle: a Pickle of its own home", `pi session: ${piSessionFilePath}`],
    tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

/** Release evidence an archived Pickle carries once its child released the runtime: restoring it needs a fresh runtime. */
function releasedArchive(cwd: string, piSessionFilePath: string): PickyAgentSession {
  const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: ID, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
  return pickle(cwd, piSessionFilePath, {
    archived: true, archivedAt: "2026-05-01T00:00:05.000Z", asyncArchiveIntentId: "intent-1",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
    asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: ID, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
  });
}

/** An idle tracked Pickle the child would resume as it starts (the shape of `session-9b1ad624`): its runtime is wanted, its folder is gone. */
function idleTracked(cwd: string, piSessionFilePath: string): PickyAgentSession {
  return pickle(cwd, piSessionFilePath, {
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "open", operations: [] },
  });
}

/** An archived tracked Pickle that never carried release evidence (the shape most archived Pickles have). */
function archivedWithoutEvidence(cwd: string, piSessionFilePath: string): PickyAgentSession {
  return pickle(cwd, piSessionFilePath, {
    archived: true, archivedAt: "2026-05-01T00:00:05.000Z",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [] },
  });
}

/** Every resume and every folder move, in the order they happened. */
class ChildRuntime implements AgentRuntime {
  readonly events: string[] = [];
  readonly handles: RuntimeSessionHandle[] = [];
  /** Pi's own refusal for a missing folder, and the handles the mock hands out otherwise. */
  private readonly mock = new MockRuntime({ trackAsyncWork: true, resumeSessions: true });
  /** When set, a resume in a folder that exists fails with it: the runtime breaks for a reason other than the folder. */
  failInExistingFolder?: Error;
  /** When set, a resume in a folder that exists attaches a runtime that tracks no async work, so the restore's coverage check fails. */
  attachWithoutAsyncTracking = false;

  create(prompt: Parameters<MockRuntime["create"]>[0], options?: RuntimeCreateOptions): Promise<RuntimeSessionHandle> { return this.mock.create(prompt, options); }

  async resume(sessionFilePath: string, options: RuntimeCreateOptions): Promise<RuntimeSessionHandle> {
    this.events.push(`resume ${options.cwd}`);
    if (this.failInExistingFolder && existsSync(options.cwd ?? "")) throw this.failInExistingFolder;
    const handle = await this.mock.resume!(sessionFilePath, options).catch((error: unknown) => { this.events.push(`refused ${options.cwd}`); throw error; });
    this.handles.push(handle);
    if (this.attachWithoutAsyncTracking) return new Proxy(handle, { get: (target, property) => property === "asyncTasks" ? undefined : Reflect.get(target, property) });
    return handle;
  }
}

async function childWithDeletedFolder(make: (cwd: string, piSessionFilePath: string) => PickyAgentSession) {
  const root = await mkdtemp(join(tmpdir(), "picky-child-folder-")); roots.push(root);
  const gone = join(root, "worktree-deleted");
  const other = join(root, "product");
  await mkdir(other);
  const piSessionFilePath = join(root, "pi-session.jsonl");
  await writeFile(piSessionFilePath, "");
  await new SessionStore(root, { scopeSessionId: ID }).save(make(gone, piSessionFilePath));
  const runtime = new ChildRuntime();
  const moves: string[] = [];
  const supervisor = new SessionSupervisor(runtime, new SessionStore(root, { scopeSessionId: ID }), {
    childSessionId: ID, liveChildSessionIds: new Set(), purgeStaleArchivedSessions: false, enableAsyncTasksForSession: () => true,
    onWorkingFolderRecovered: (cwd) => { runtime.events.push(`move ${cwd}`); moves.push(cwd); },
  });
  await supervisor.load();
  supervisors.push(supervisor);
  return { supervisor, runtime, moves, gone, other, session: () => supervisor.get(ID)! };
}

describe("a child whose Pickle's working folder is gone", () => {
  it("leaves the disk alone for a view and a refused follow-up, and refuses input with the folder-missing code", async () => {
    const f = await childWithDeletedFolder((cwd, file) => pickle(cwd, file));

    await f.supervisor.listSlashCommands(ID);
    const refusal = await f.supervisor.followUp(ID, "are you there?").catch((error: unknown) => error);

    expect(refusal).toMatchObject({ code: "workingDirectoryMissing" });
    expect(existsSync(f.gone)).toBe(false);
    // The Pickle keeps its finished state: only the message was refused.
    expect(f.session().status).toBe("completed");
    expect(f.moves).toEqual([]);
  });

  it("keeps an idle tracked Pickle completed when its start-up resume is refused for the folder, and still creates nothing", async () => {
    const f = await childWithDeletedFolder(idleTracked);

    expect(f.runtime.events).toEqual([`resume ${f.gone}`, `refused ${f.gone}`]);
    expect(f.session().status).toBe("completed");
    await expect(f.supervisor.followUp(ID, "continue")).rejects.toMatchObject({ code: "workingDirectoryMissing" });
    expect(existsSync(f.gone)).toBe(false);
    expect(f.session().status).toBe("completed");
  });

  it("recovers into an existing folder: not refused as a child's runtime, the process moves before the runtime attaches, the next input is accepted", async () => {
    const f = await childWithDeletedFolder((cwd, file) => pickle(cwd, file));
    await expect(f.supervisor.followUp(ID, "first")).rejects.toMatchObject({ code: "workingDirectoryMissing" });

    await f.supervisor.recoverWorkingDirectory(ID, f.other);

    expect(f.session().cwd).toBe(f.other);
    expect(f.runtime.events).toEqual([`resume ${f.gone}`, `refused ${f.gone}`, `move ${f.other}`, `resume ${f.other}`]);
    await expect(f.supervisor.followUp(ID, "second")).resolves.toBeDefined();
    expect(existsSync(f.gone)).toBe(false);
  });

  it("puts the process back where it stood when the recovery fails after it moved into the chosen folder", async () => {
    const f = await childWithDeletedFolder((cwd, file) => pickle(cwd, file));
    f.runtime.failInExistingFolder = new Error("runtime exploded");

    await expect(f.supervisor.recoverWorkingDirectory(ID, f.other)).rejects.toThrow("Could not continue this Pickle in the chosen folder");

    expect(f.session().cwd).toBe(f.gone);
    expect(f.moves).toEqual([f.other, fallbackProcessCwd(f.gone)]);
  });

  it("recreates the folder empty on the user's request, moves the process into it, and tells the model", async () => {
    const f = await childWithDeletedFolder((cwd, file) => pickle(cwd, file));

    await f.supervisor.recoverWorkingDirectory(ID);

    expect(existsSync(f.gone)).toBe(true);
    expect(f.moves).toEqual([f.gone]);
    expect(f.session().messages?.at(-1)).toMatchObject({ kind: "system", presentation: { code: "workingDirectoryRecreated", params: { detail: f.gone } } });
  });
});

describe("restoring an archived Pickle whose working folder is gone", () => {
  it("without release evidence only clears the archive: no runtime, no folder, and the next message is offered recovery", async () => {
    const f = await childWithDeletedFolder(archivedWithoutEvidence);

    await f.supervisor.setSessionArchived(ID, false);

    expect(f.session().archived).toBe(false);
    expect(f.runtime.events).toEqual([]);
    expect(existsSync(f.gone)).toBe(false);
    await expect(f.supervisor.followUp(ID, "continue")).rejects.toMatchObject({ code: "workingDirectoryMissing" });
    expect(existsSync(f.gone)).toBe(false);
  });

  it("with release evidence recreates the folder the way the recovery does, then starts the fresh runtime and tells the model", async () => {
    const f = await childWithDeletedFolder(releasedArchive);

    await f.supervisor.setSessionArchived(ID, false);

    expect(f.session().archived).toBe(false);
    expect(existsSync(f.gone)).toBe(true);
    expect(f.runtime.events).toEqual([`resume ${f.gone}`, `refused ${f.gone}`, `move ${f.gone}`, `resume ${f.gone}`]);
    expect(f.session().messages?.at(-1)).toMatchObject({ kind: "system", presentation: { code: "workingDirectoryRecreated", params: { detail: f.gone } } });
  });

  it("with release evidence stays archived and leaves no folder and no notice when the fresh runtime still fails", async () => {
    const f = await childWithDeletedFolder(releasedArchive);
    f.runtime.failInExistingFolder = new Error("runtime exploded");

    await expect(f.supervisor.setSessionArchived(ID, false)).rejects.toThrow("Fresh async runtime owner unavailable");

    expect(f.session().archived).toBe(true);
    expect(existsSync(f.gone)).toBe(false);
    expect(f.session().messages?.some((message) => message.kind === "system" && message.presentation?.code === "workingDirectoryRecreated")).toBeFalsy();
    // The folder is refused again, and a later message is offered the recovery instead of a stale "you can continue" notice.
    expect(f.moves.at(-1)).not.toBe(f.gone);
  });

  it("with release evidence keeps the folder it made when a runtime did attach but failed its checks, for reconciliation to decide", async () => {
    const f = await childWithDeletedFolder(releasedArchive);
    f.runtime.attachWithoutAsyncTracking = true;

    await expect(f.supervisor.setSessionArchived(ID, false)).rejects.toThrow("Fresh async runtime owner unavailable");

    expect(f.session().archived).toBe(true);
    expect(existsSync(f.gone)).toBe(true);
    expect(f.moves.at(-1)).toBe(f.gone);
  });

  it("with release evidence and the folder in place starts the runtime without creating anything", async () => {
    const f = await childWithDeletedFolder(releasedArchive);
    await mkdir(f.gone);

    await f.supervisor.setSessionArchived(ID, false);

    expect(f.session().archived).toBe(false);
    expect(f.runtime.events).toEqual([`resume ${f.gone}`]);
    expect(f.session().messages?.some((message) => message.kind === "system" && message.presentation?.code === "workingDirectoryRecreated")).toBeFalsy();
  });
});
