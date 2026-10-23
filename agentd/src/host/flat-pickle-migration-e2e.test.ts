/**
 * The primary's legacy flat Pickles move into child homes when a Host starts the primary, with real processes (mock runtime that
 * resumes): the Host, the primary, and the child a follow-up starts. Field evidence 2026-10-23: 11 Pickles from before step 2f
 * still lived as `sessions/<id>.json`, the primary ran one of them at every start, and none of them slept.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to this test process.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { SessionStore } from "../session-store.js";
import { startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => { await host?.stop(); host = undefined; });

const LIVE = "session-flat-live";
const EVIDENCE = "session-flat-archived-evidence";
const GONE = "session-flat-folder-gone";
const NOT_A_PICKLE = "session-flat-routed-task";

const flatPath = (supportDir: string, id: string) => join(supportDir, "sessions", `${id}.json`);
const homePath = (supportDir: string, id: string) => join(supportDir, "sessions", id, `${id}.json`);
const folderOf = (supportDir: string, id: string) => join(supportDir, "work", id);

function pickle(supportDir: string, id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = "2026-10-20T00:00:00.000Z";
  return {
    id, revision: 0, title: `Pickle ${id}`, status: "completed", cwd: folderOf(supportDir, id), createdAt: now, updatedAt: now,
    logs: ["manual pickle: a legacy Pickle", `pi session: ${join(supportDir, "pi-sessions", `${id}.jsonl`)}`],
    tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    piSessionFilePath: join(supportDir, "pi-sessions", `${id}.jsonl`), notifyMainOnCompletion: false, notifyMacOSOnCompletion: false,
    ...overrides,
  };
}

function releasedArchive(supportDir: string, id: string): PickyAgentSession {
  const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
  return pickle(supportDir, id, {
    archived: true, archivedAt: "2026-10-20T00:00:05.000Z", asyncArchiveIntentId: "intent-1",
    asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
    asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
  });
}

/** What the legacy files held before the Host started, as the app's store wrote them. */
const seeded = new Map<string, string>();

async function seed(supportDir: string): Promise<void> {
  await mkdir(join(supportDir, "pi-sessions"), { recursive: true });
  for (const id of [LIVE, EVIDENCE, GONE]) await writeFile(join(supportDir, "pi-sessions", `${id}.jsonl`), "");
  // The live one and the archived one have their folders; the third names a folder that no longer exists.
  await mkdir(folderOf(supportDir, LIVE), { recursive: true });
  await mkdir(folderOf(supportDir, EVIDENCE), { recursive: true });
  const store = new SessionStore(supportDir);
  const sessions = [
    pickle(supportDir, LIVE),
    releasedArchive(supportDir, EVIDENCE),
    pickle(supportDir, GONE),
    // The mock runtime's `route` and `createTask` write sessions like this one: flat, and not a Pickle.
    pickle(supportDir, NOT_A_PICKLE, { logs: ["routed task"] }),
  ];
  for (const session of sessions) await store.save(session);
  // Saved again as loaded: the form a daemon of today writes, as the app's own files are, which the primary's startup load leaves as it is.
  for (const loaded of await store.loadAll()) await store.save(loaded);
  for (const session of sessions) seeded.set(session.id, await readFile(flatPath(supportDir, session.id), "utf8"));
}

async function start(): Promise<{ real: RealHost; control: Peer; client: Peer }> {
  seeded.clear();
  const real = await startRealHost({ seed, env: { PICKY_AGENTD_MOCK_RESUME: "1", PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1" } });
  host = real;
  const control = await real.open("/host");
  const client = await real.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  return { real, control, client };
}

const listed = async (client: Peer) => {
  const reply = await client.requestRaw({ type: "listPickles" }, 60_000);
  return (reply.sessions as Array<{ id: string; status: string; archived?: boolean }>).map(({ id, status, archived }) => ({ id, status, archived: archived === true })).sort((a, b) => a.id.localeCompare(b.id));
};
const children = async (control: Peer) => ((await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string }>).map((child) => child.sessionId);

describe("a Host that starts a primary with legacy flat Pickles", () => {
  it("moves each Pickle into its own home byte for byte, leaves what is not a Pickle, and shows the same Pickles", async () => {
    const { real, control, client } = await start();

    // The files are what they were, the archived Pickle's release evidence included: the primary's startup load leaves a session in today's form as it is.
    for (const id of [LIVE, EVIDENCE, GONE]) expect(await readFile(homePath(real.supportDir, id), "utf8")).toBe(seeded.get(id));
    for (const id of [LIVE, EVIDENCE, GONE]) expect(existsSync(flatPath(real.supportDir, id))).toBe(false);
    expect(await readFile(flatPath(real.supportDir, NOT_A_PICKLE), "utf8")).toBe(seeded.get(NOT_A_PICKLE));
    expect(existsSync(join(real.supportDir, "sessions", NOT_A_PICKLE))).toBe(false);
    expect(existsSync(join(real.supportDir, ".flat-pickle-migration"))).toBe(false);
    // The same three Pickles as before the move; none of them runs anywhere yet, and nothing made a folder for the one that has none.
    expect((await listed(client)).filter((session) => session.id !== NOT_A_PICKLE)).toEqual([
      { id: EVIDENCE, status: "completed", archived: true },
      { id: LIVE, status: "completed", archived: false },
      { id: GONE, status: "completed", archived: false },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    expect(await children(control)).toEqual([]);
    expect(existsSync(folderOf(real.supportDir, GONE))).toBe(false);
  }, 300_000);

  it("starts a child for a follow-up to a migrated Pickle, and refuses one whose folder is gone without making the folder", async () => {
    const { real, control, client } = await start();

    expect((await client.requestRaw({ type: "followUp", sessionId: LIVE, text: "continue" }, 120_000)).type).toBe("ack");
    expect(await children(control)).toEqual([LIVE]);

    const refused = await client.requestRaw({ type: "followUp", sessionId: GONE, text: "continue" }, 120_000);
    expect(refused).toMatchObject({ type: "error", code: "workingDirectoryMissing" });
    expect(existsSync(folderOf(real.supportDir, GONE))).toBe(false);
    expect(await children(control)).toEqual(expect.arrayContaining([LIVE]));
  }, 300_000);
});
