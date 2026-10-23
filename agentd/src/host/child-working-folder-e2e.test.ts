/**
 * A Pickle's child never recreates the working folder of a session it resumes, with real processes (mock runtime that resumes
 * and refuses a missing folder the way Pi does): a Host, a primary, and a child the Host starts for a Pickle of a child home
 * whose folder the user deleted. Field evidence 2026-10-23 (build 2433): a child started for an archived Pickle made its deleted
 * worktree again as an empty directory (`child cwd stabilized` at the child's start).
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to this test process.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { SessionStore } from "../session-store.js";
import { startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => { await host?.stop(); host = undefined; });

const LIVE = "session-live";
const EVIDENCE = "session-archived-evidence";
const PLAIN = "session-archived-plain";
const gone = (supportDir: string, id: string) => join(supportDir, "deleted-worktrees", id);

function pickle(supportDir: string, id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = "2026-10-20T00:00:00.000Z";
  return {
    id, revision: 0, title: `Pickle ${id}`, status: "completed", cwd: gone(supportDir, id), createdAt: now, updatedAt: now,
    logs: ["manual pickle: a Pickle of a child home", `pi session: ${join(supportDir, "pi-sessions", `${id}.jsonl`)}`],
    tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

/** Release evidence an archived Pickle carries once its child released the runtime: restoring it needs a fresh runtime. */
function releasedArchive(supportDir: string, id: string): PickyAgentSession {
  const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
  return pickle(supportDir, id, {
    archived: true, archivedAt: "2026-10-20T00:00:05.000Z", asyncArchiveIntentId: "intent-1",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
    asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
  });
}

async function seed(supportDir: string): Promise<void> {
  await mkdir(join(supportDir, "pi-sessions"), { recursive: true });
  for (const id of [LIVE, EVIDENCE, PLAIN]) await writeFile(join(supportDir, "pi-sessions", `${id}.jsonl`), "");
  const save = (session: PickyAgentSession) => new SessionStore(supportDir, { scopeSessionId: session.id }).save(session);
  await save(pickle(supportDir, LIVE));
  await save(releasedArchive(supportDir, EVIDENCE));
  await save(pickle(supportDir, PLAIN, {
    archived: true, archivedAt: "2026-10-20T00:00:05.000Z",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [] },
  }));
}

async function start(): Promise<{ real: RealHost; control: Peer; client: Peer }> {
  const real = await startRealHost({ seed, env: { PICKY_AGENTD_MOCK_RESUME: "1", PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
  host = real;
  const control = await real.open("/host");
  const client = await real.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  return { real, control, client };
}

const children = async (control: Peer) => ((await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number }>).map((child) => child.sessionId);
const statusOf = async (client: Peer, id: string) => {
  const reply = await client.requestRaw({ type: "listPickles" }, 60_000);
  return (reply.sessions as Array<{ id: string; status: string; archived?: boolean }>).find((session) => session.id === id);
};

describe("a child woken for a Pickle whose working folder the user deleted", () => {
  it("creates nothing on disk for a hint or a follow-up, refuses the follow-up as folder-missing, and accepts the next one after a recovery", async () => {
    const { real, control, client } = await start();

    expect((await client.request({ type: "warmSession", sessionId: LIVE }, 120_000)).type).toBe("ack");
    expect(await children(control)).toEqual([LIVE]);
    expect(existsSync(gone(real.supportDir, LIVE))).toBe(false);
    // The child says what it did at start: it resumes, and it found the folder missing.
    expect(real.output().split("\n").filter((line) => line.includes("child cwd stabilized") && line.includes(`sessionId="${LIVE}"`)).at(-1)).toMatch(/resume=1 missing=1/);

    const refused = await client.requestRaw({ type: "followUp", sessionId: LIVE, text: "are you there?" }, 60_000);
    expect(refused).toMatchObject({ type: "error", code: "workingDirectoryMissing" });
    expect(existsSync(gone(real.supportDir, LIVE))).toBe(false);
    // The card keeps its finished state: the missing folder alone does not block the Pickle.
    expect(await statusOf(client, LIVE)).toMatchObject({ status: "completed" });

    const folder = join(real.supportDir, "recovered");
    await mkdir(folder);
    expect((await client.request({ type: "recoverWorkingDirectory", sessionId: LIVE, cwd: folder }, 60_000)).type).toBe("ack");
    expect(real.output()).toContain(`child cwd moved sessionId="${LIVE}" cwd=${JSON.stringify(folder)}`);

    const accepted = await client.requestRaw({ type: "followUp", sessionId: LIVE, text: "now?" }, 60_000);
    expect(accepted.type).toBe("ack");
    expect(existsSync(gone(real.supportDir, LIVE))).toBe(false);
  }, 300_000);

  it("moves its process into the folder once the user put it back by hand and the next message resumed there", async () => {
    const { real, client } = await start();
    expect((await client.request({ type: "warmSession", sessionId: LIVE }, 120_000)).type).toBe("ack");
    expect(await client.requestRaw({ type: "followUp", sessionId: LIVE, text: "are you there?" }, 60_000)).toMatchObject({ type: "error", code: "workingDirectoryMissing" });
    expect(real.output()).not.toContain(`child cwd moved sessionId="${LIVE}"`);

    await mkdir(gone(real.supportDir, LIVE), { recursive: true });
    expect((await client.requestRaw({ type: "followUp", sessionId: LIVE, text: "now?" }, 60_000)).type).toBe("ack");

    expect(real.output()).toContain(`child cwd moved sessionId="${LIVE}" cwd=${JSON.stringify(gone(real.supportDir, LIVE))}`);
  }, 300_000);

  it("restores an archived Pickle without release evidence by clearing the archive only, and offers recovery on the next message", async () => {
    const { real, control, client } = await start();

    expect((await client.request({ type: "setPickleArchived", sessionId: PLAIN, archived: false }, 120_000)).type).toBe("pickleSessionUpdated");

    expect(await children(control)).toEqual([PLAIN]);
    expect(await statusOf(client, PLAIN)).toMatchObject({ archived: false });
    expect(existsSync(gone(real.supportDir, PLAIN))).toBe(false);
    const refused = await client.requestRaw({ type: "followUp", sessionId: PLAIN, text: "continue" }, 60_000);
    expect(refused).toMatchObject({ type: "error", code: "workingDirectoryMissing" });
    expect(existsSync(gone(real.supportDir, PLAIN))).toBe(false);
  }, 300_000);

  it("restores an archived Pickle with release evidence by recreating its folder, because only that restore needs a fresh runtime", async () => {
    const { real, control, client } = await start();

    expect((await client.request({ type: "setPickleArchived", sessionId: EVIDENCE, archived: false }, 120_000)).type).toBe("pickleSessionUpdated");

    expect(await children(control)).toEqual([EVIDENCE]);
    expect(await statusOf(client, EVIDENCE)).toMatchObject({ archived: false });
    expect(existsSync(gone(real.supportDir, EVIDENCE))).toBe(true);
  }, 300_000);
});
