/**
 * The primary's legacy flat Pickles move into child homes once, byte for byte, in a primary a Host started. The observable
 * contract: where the files are afterwards, that nothing else moves, and that the primary then holds a migrated Pickle as a
 * child session whose archived release evidence is intact.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasQuiescentReleasedAsyncOwner } from "../domain/session-supervisor-projection-policy.js";
import type { PickyAgentSession } from "../protocol.js";
import { MockRuntime } from "../runtime/mock-runtime.js";
import { SessionStore } from "../session-store.js";
import { SessionSupervisor } from "../session-supervisor.js";
import { FLAT_PICKLE_STAGING_FOLDER, migrateFlatPickles, type FlatPickleMigration } from "./flat-pickle-migration.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

async function support(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "picky-flat-migration-"));
  roots.push(root);
  await mkdir(join(root, "sessions"));
  return root;
}

function pickle(id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = "2026-10-20T00:00:00.000Z";
  return {
    id, revision: 0, title: `Pickle ${id}`, status: "completed", cwd: "/work/legacy", createdAt: now, updatedAt: now,
    logs: ["manual pickle: a legacy Pickle", "pi session: /pi/legacy.jsonl"],
    tools: [], artifacts: [], changedFiles: [], activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

/** A file shaped the way an older Picky wrote it: an unknown field, odd key order and spacing, a trailing newline. Saving it again would change it. */
const flatText = (session: PickyAgentSession): string => `{ "zz_future_field": [1, 2,  3],\n  ${JSON.stringify(session).slice(1, -1)} }\n`;

const flatPath = (root: string, id: string) => join(root, "sessions", `${id}.json`);
const homePath = (root: string, id: string) => join(root, "sessions", id, `${id}.json`);
const hostPrimary = { liveChildSessionIds: new Set<string>() };

async function seedFlat(root: string, session: PickyAgentSession): Promise<string> {
  const text = flatText(session);
  await writeFile(flatPath(root, session.id), text);
  return text;
}

describe("migrating the primary's flat Pickles into child homes", () => {
  it("moves the bytes of a flat Pickle into its home, removes the flat file, and leaves no staging folder", async () => {
    const root = await support();
    const text = await seedFlat(root, pickle("session-a"));

    const results = await migrateFlatPickles(root, { ...hostPrimary, log: () => {} });

    expect(results).toMatchObject([{ sessionId: "session-a", outcome: "moved" }]);
    expect(await readFile(homePath(root, "session-a"), "utf8")).toBe(text);
    expect(existsSync(flatPath(root, "session-a"))).toBe(false);
    expect(await readdir(join(root, "sessions", "session-a"))).toEqual(["session-a.json"]);
    expect(existsSync(join(root, FLAT_PICKLE_STAGING_FOLDER))).toBe(false);
  });

  it("leaves everything that is not a flat Pickle of a primary the Host started, and is idempotent", async () => {
    const root = await support();
    const plain = await seedFlat(root, pickle("session-plain", { logs: ["routed task"] }));
    const stranger = flatText(pickle("session-other"));
    await writeFile(flatPath(root, "session-misnamed"), stranger);
    await writeFile(flatPath(root, "session-broken"), "{ not json");
    const live = await seedFlat(root, pickle("session-live"));
    await writeFile(join(root, "sessions", ".session-temp.1.tmp"), "partial");
    const pair = await seedFlat(root, pickle("session-pair"));
    await mkdir(join(root, "sessions", "session-pair"));
    await writeFile(homePath(root, "session-pair"), pair);
    const moved = await seedFlat(root, pickle("session-moves"));

    const first = await migrateFlatPickles(root, { liveChildSessionIds: new Set(["session-live"]), log: () => {} });
    const second = await migrateFlatPickles(root, { liveChildSessionIds: new Set(["session-live"]), log: () => {} });

    expect(first.map((result) => result.sessionId)).toEqual(["session-moves"]);
    expect(second).toEqual([]);
    expect(await readFile(homePath(root, "session-moves"), "utf8")).toBe(moved);
    expect(await readFile(flatPath(root, "session-plain"), "utf8")).toBe(plain);
    expect(await readFile(flatPath(root, "session-misnamed"), "utf8")).toBe(stranger);
    expect(await readFile(flatPath(root, "session-broken"), "utf8")).toBe("{ not json");
    expect(await readFile(flatPath(root, "session-live"), "utf8")).toBe(live);
    expect(existsSync(join(root, "sessions", "session-live"))).toBe(false);
    expect(await readFile(flatPath(root, "session-pair"), "utf8")).toBe(pair);
    expect(existsSync(join(root, "sessions", ".session-temp.1.tmp"))).toBe(true);
  });

  it("does nothing in a child's store or in a primary no Host started", async () => {
    const root = await support();
    const text = await seedFlat(root, pickle("session-a"));

    expect(await migrateFlatPickles(root, { childSessionId: "session-a", liveChildSessionIds: new Set(), log: () => {} })).toEqual([]);
    expect(await migrateFlatPickles(root, { log: () => {} })).toEqual([]);

    expect(await readFile(flatPath(root, "session-a"), "utf8")).toBe(text);
    expect(existsSync(join(root, "sessions", "session-a"))).toBe(false);
  });

  it("clears the half-built home an earlier crash left in the staging folder and still migrates", async () => {
    const root = await support();
    const text = await seedFlat(root, pickle("session-a"));
    await mkdir(join(root, FLAT_PICKLE_STAGING_FOLDER, "session-a"), { recursive: true });
    await writeFile(join(root, FLAT_PICKLE_STAGING_FOLDER, "session-a", "session-a.json"), "half of a fi");

    await migrateFlatPickles(root, { ...hostPrimary, log: () => {} });

    expect(await readFile(homePath(root, "session-a"), "utf8")).toBe(text);
    expect(existsSync(join(root, FLAT_PICKLE_STAGING_FOLDER))).toBe(false);
  });

  it("leaves a crash between the rename and the removal as an identical pair that the startup consolidation resolves without losing the session", async () => {
    const root = await support();
    const text = await seedFlat(root, pickle("session-a"));
    await mkdir(join(root, "sessions", "session-a"));
    await writeFile(homePath(root, "session-a"), text);

    expect(await migrateFlatPickles(root, { ...hostPrimary, log: () => {} })).toEqual([]);
    const store = new SessionStore(root);
    await store.consolidateFlatCopies({ skipSessionIds: new Set(), log: () => {} });

    expect(existsSync(flatPath(root, "session-a"))).toBe(false);
    expect(await readFile(homePath(root, "session-a"), "utf8")).toBe(text);
    expect((await store.loadAll()).map((session) => session.id)).toEqual(["session-a"]);
  });

  it("reports each migrated session once, through the log hook the daemon log uses", async () => {
    const root = await support();
    await seedFlat(root, pickle("session-a"));
    await seedFlat(root, pickle("session-b"));
    const logged: FlatPickleMigration[] = [];

    await migrateFlatPickles(root, { ...hostPrimary, log: (result) => logged.push(result) });

    expect(logged.map((result) => `${result.sessionId}:${result.outcome}`).sort()).toEqual(["session-a:moved", "session-b:moved"]);
  });
});

describe("a primary the Host started after the migration", () => {
  function releasedArchive(id: string): PickyAgentSession {
    const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
    return pickle(id, {
      archived: true, archivedAt: "2026-10-20T00:00:05.000Z", asyncArchiveIntentId: "intent-1",
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
      asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
      asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
    });
  }

  it("moves an archived Pickle's release evidence byte for byte, and the primary that then loads it holds it as intact, without a runtime", async () => {
    const root = await support();
    const text = await seedFlat(root, releasedArchive("session-released"));
    await seedFlat(root, pickle("session-idle"));

    await migrateFlatPickles(root, { ...hostPrimary, log: () => {} });
    expect(await readFile(homePath(root, "session-released"), "utf8")).toBe(text);
    expect(existsSync(flatPath(root, "session-released"))).toBe(false);

    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(root), { ...hostPrimary, purgeStaleArchivedSessions: false });
    await supervisor.load();
    await supervisor.drainWrites(2_000);

    expect(hasQuiescentReleasedAsyncOwner(supervisor.get("session-released")!)).toBe(true);
    // Held as any child-home Pickle: its runtime belongs to a child, and its home is where its file stays.
    expect(supervisor.runsInChild("session-idle")).toBe(true);
    expect(supervisor.runsInChild("session-released")).toBe(true);
    expect(existsSync(flatPath(root, "session-released"))).toBe(false);
    expect(hasQuiescentReleasedAsyncOwner(JSON.parse(await readFile(homePath(root, "session-released"), "utf8")))).toBe(true);
  });

  it("migrates in its own load, before it reads the sessions", async () => {
    const root = await support();
    await new SessionStore(root).save(pickle("session-idle"));
    const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(root), { ...hostPrimary, purgeStaleArchivedSessions: false });

    await supervisor.load();

    expect(existsSync(homePath(root, "session-idle"))).toBe(true);
    expect(existsSync(flatPath(root, "session-idle"))).toBe(false);
    expect(supervisor.get("session-idle")?.status).toBe("completed");
  });
});
