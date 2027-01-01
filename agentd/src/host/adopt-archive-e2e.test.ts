/**
 * The app hands over archives the daemons never recorded (`adoptSessionArchive`), through a real Host with a mock runtime:
 * sessions stored by an earlier run with no `archived` field, as in the report where the phone listed ten of them as active.
 */
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Peer, startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

/** Old on purpose: a retention clock that started at the last activity would delete these at the next start. */
const OLD = "2026-05-01T00:00:00.000Z";
const IDS = Array.from({ length: 10 }, (_, index) => `p${index}`);

async function seed(supportDir: string): Promise<void> {
  for (const [index, id] of IDS.entries()) {
    const tracked = index % 2 === 0 ? {
      asyncControl: { controlGeneration: 1, admissionState: "open", operations: [] },
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true },
    } : {};
    await mkdir(join(supportDir, "sessions", id), { recursive: true });
    await writeFile(join(supportDir, "sessions", id, `${id}.json`), JSON.stringify({
      id, revision: 0, title: id, status: "completed", cwd: supportDir, createdAt: OLD, updatedAt: OLD,
      logs: ["Picky handoff: investigate"], tools: [], artifacts: [], changedFiles: [], ...tracked,
    }));
  }
}

const stored = (id: string) => JSON.parse(readFileSync(`${host!.supportDir}/sessions/${id}/${id}.json`, "utf8")) as { archived?: boolean; archivedAt?: string };
const listed = async (cli: Peer) => ((await cli.request({ type: "listPickles" })).sessions as Array<{ id: string; archived?: boolean }>);

describe("archives only the app remembers", () => {
  it("are recorded all at once with no child started, stay through a restart with auto-delete on, and never undo a restore", async () => {
    const env = { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1", PICKY_ARCHIVED_PICKLE_AUTO_DELETE: "1" };
    host = await startRealHost({ env, seed });
    const control = await host.open("/host");
    const app = await host.open();
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" });
    expect((await listed(app)).filter((session) => session.archived !== true)).toHaveLength(10);

    const startedAt = Date.now();
    const replies = await Promise.all(IDS.map((id) => app.request({ type: "adoptSessionArchive", sessionId: id })));

    expect(replies.map((reply) => reply.type)).toEqual(IDS.map(() => "ack"));
    expect((await listed(app)).filter((session) => session.archived === true)).toHaveLength(10);
    for (const id of IDS) expect(Date.parse(stored(id).archivedAt!)).toBeGreaterThanOrEqual(startedAt);
    expect((await control.request({ type: "listPickleDaemons" })).children).toEqual([]);

    // Restored by another client; the app's list is older than that.
    await app.request({ type: "setPickleArchived", sessionId: "p1", archived: false }, 120_000);
    await app.request({ type: "adoptSessionArchive", sessionId: "p1" });
    expect(stored("p1").archived).toBe(false);

    const { supportDir } = host;
    await host.terminate();
    const next = await startRealHost({ env, supportDir });
    const first = host;
    host = next;
    try {
      const sessions = await listed(await next.open());
      expect(sessions.map((session) => session.id).sort()).toEqual(IDS);
      expect(sessions.filter((session) => session.archived === true)).toHaveLength(9);
    } finally { await first.stop(); }
  }, 300_000);
});
