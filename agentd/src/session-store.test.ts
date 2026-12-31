import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasQuiescentReleasedAsyncOwner } from "./domain/session-supervisor-projection-policy.js";
import { FLAT_COPY_BACKUP_PREFIX, ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, SessionStore } from "./session-store.js";
import type { PickyAgentSession } from "./protocol.js";

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), "picky-session-store-"));
}

function makeSession(overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  const now = new Date().toISOString();
  return {
    id: "session-test",
    revision: 0,
    title: "Test",
    status: "queued",
    cwd: "/tmp",
    createdAt: now,
    updatedAt: now,
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

describe("SessionStore (legacy / primary layout)", () => {
  it("saves sessions directly under sessions/", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    await store.save(makeSession({ id: "alpha" }));
    await store.save(makeSession({ id: "beta" }));
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["alpha.json", "beta.json"]);
    const all = await store.loadAll();
    expect(all.map((session) => session.id).sort()).toEqual(["alpha", "beta"]);
  });

  it("compatibility matrix legacy persistence: normalizes a session without revision to zero", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    const { revision: _revision, ...legacy } = makeSession({ id: "legacy-revision" });
    const sessionsDir = join(root, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "legacy-revision.json"), JSON.stringify(legacy));

    const [loaded] = await store.loadAll();

    expect(loaded?.revision).toBe(0);
    expect(JSON.parse(readFileSync(join(sessionsDir, "legacy-revision.json"), "utf8"))).toMatchObject({ revision: 0 });
  });

  it("preserves revision across save and reload", async () => {
    const store = new SessionStore(tmpRoot());
    await store.save(makeSession({ id: "revision-round-trip", revision: 7 }));

    expect((await store.loadAll())[0]?.revision).toBe(7);
  });

  it("backfills absent lastRequest from the most recent nonempty recognized legacy log and persists it", async () => {
    const root = tmpRoot();
    const sessionsDir = join(root, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const sources = [
      ["steer", "  steer: focus the failing test  ", { source: "steer", text: "focus the failing test" }],
      ["follow-up", "follow-up: add a regression", { source: "followUp", text: "add a regression" }],
      ["handoff", "Picky handoff: continue the investigation", { source: "handoff", text: "continue the investigation" }],
      ["extension", "extension ui answer: Scope?: Project", { source: "extensionAnswer", text: "Scope?: Project" }],
      ["transcript", "source transcript:  Original user request  ", { source: "transcript", text: "Original user request" }],
    ] as const;
    for (const [id, log] of sources) {
      writeFileSync(join(sessionsDir, `${id}.json`), JSON.stringify(makeSession({ id, revision: 7, logs: ["follow-up: older request", log, "unrecognized newer noise"] })));
    }

    const loaded = await new SessionStore(root).loadAll();

    for (const [id, _log, lastRequest] of sources) {
      expect(loaded.find((session) => session.id === id)?.lastRequest).toEqual(lastRequest);
      expect(JSON.parse(readFileSync(join(sessionsDir, `${id}.json`), "utf8"))).toMatchObject({ lastRequest, revision: 7 });
    }
    const persisted = sources.map(([id]) => readFileSync(join(sessionsDir, `${id}.json`), "utf8"));
    expect((await new SessionStore(root).loadAll()).map((session) => session.lastRequest)).toEqual(expect.arrayContaining(sources.map(([, , lastRequest]) => lastRequest)));
    expect(sources.map(([id]) => readFileSync(join(sessionsDir, `${id}.json`), "utf8"))).toEqual(persisted);
  });

  it("loads a message saved while the inbox was called reminders with its reference as inboxItem, for Pickles and the main agent", async () => {
    const root = tmpRoot();
    const sessionsDir = join(root, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const reference = { id: "reminder-3cdddcd3-c6d", title: "PR #812 follow-up" };
    const userText = { id: "m1", kind: "user_text", createdAt: "2026-11-08T05:40:00.000Z", text: "the release is out", reminder: reference };
    writeFileSync(join(sessionsDir, "reminder-era.json"), JSON.stringify({ ...makeSession({ id: "reminder-era" }), messages: [userText] }));
    writeFileSync(join(root, "picky.json"), JSON.stringify({ messages: [{ role: "user", text: "the release is out", createdAt: "2026-11-08T05:40:00.000Z", reminder: reference }] }));

    const store = new SessionStore(root);
    const [loaded] = await store.loadAll();
    const main = await store.loadMainAgentState();

    expect(loaded?.messages?.[0]?.inboxItem).toEqual(reference);
    expect(main.messages[0]?.inboxItem).toEqual(reference);
    // The Pickle's file is written back under the current name, so the next load has nothing to move.
    const persisted = JSON.parse(readFileSync(join(sessionsDir, "reminder-era.json"), "utf8")) as { messages: Array<Record<string, unknown>> };
    expect(persisted.messages[0]).toMatchObject({ inboxItem: reference });
    expect(persisted.messages[0]).not.toHaveProperty("reminder");
  });

  it("preserves every present typed lastRequest source without rewriting it", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    const sources = ["steer", "followUp", "handoff", "extensionAnswer", "transcript"] as const;
    for (const source of sources) {
      await store.save(makeSession({ id: `typed-${source}`, logs: ["follow-up: legacy replacement"], lastRequest: { source, text: `typed ${source}` } }));
    }

    const loaded = await store.loadAll();

    for (const source of sources) {
      expect(loaded.find((session) => session.id === `typed-${source}`)?.lastRequest).toEqual({ source, text: `typed ${source}` });
    }
  });

  it("ignores blank recognized logs and newer noise when backfilling a legacy request", async () => {
    const root = tmpRoot();
    const sessionsDir = join(root, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "legacy-fallback.json"), JSON.stringify(makeSession({
      id: "legacy-fallback",
      logs: ["follow-up: durable request  ", "Picky handoff:   ", " source transcript: not a legacy transcript prefix", "later unrecognized noise"],
    })));
    writeFileSync(join(sessionsDir, "legacy-empty.json"), JSON.stringify(makeSession({ id: "legacy-empty", logs: ["steer:  ", "unrecognized"] })));

    const loaded = await new SessionStore(root).loadAll();

    expect(loaded.find((session) => session.id === "legacy-fallback")?.lastRequest).toEqual({ source: "followUp", text: "durable request" });
    expect(loaded.find((session) => session.id === "legacy-empty")?.lastRequest).toBeUndefined();
    expect(JSON.parse(readFileSync(join(sessionsDir, "legacy-empty.json"), "utf8"))).not.toHaveProperty("lastRequest");
  });

  it("does not persist a nested legacy migration into the primary flat layout", async () => {
    const root = tmpRoot();
    const scoped = new SessionStore(root, { scopeSessionId: "nested-legacy" });
    await scoped.save(makeSession({ id: "nested-legacy", logs: ["steer: scoped request"] }));
    const nestedPath = join(root, "sessions", "nested-legacy", "nested-legacy.json");
    const raw = JSON.parse(readFileSync(nestedPath, "utf8")) as Record<string, unknown>;
    delete raw.lastRequest;
    writeFileSync(nestedPath, JSON.stringify(raw));

    const [loaded] = await new SessionStore(root).loadAll();

    expect(loaded?.lastRequest).toEqual({ source: "steer", text: "scoped request" });
    expect(JSON.parse(readFileSync(nestedPath, "utf8"))).not.toHaveProperty("lastRequest");
    expect(existsSync(join(root, "sessions", "nested-legacy.json"))).toBe(false);

    const [owned] = await scoped.loadAll();
    expect(owned?.lastRequest).toEqual({ source: "steer", text: "scoped request" });
    expect(JSON.parse(readFileSync(nestedPath, "utf8"))).toMatchObject({ lastRequest: owned?.lastRequest });
    expect(existsSync(join(root, "sessions", "nested-legacy.json"))).toBe(false);
  });

  it.each(["flat", "scoped"] as const)("compatibility matrix rollback: preserves unknown fields while backfilling requests in %s storage", async (layout) => {
    const root = tmpRoot();
    const store = new SessionStore(root, layout === "scoped" ? { scopeSessionId: "future-revision" } : {});
    const sessionsDir = join(root, "sessions", ...(layout === "scoped" ? ["future-revision"] : []));
    mkdirSync(sessionsDir, { recursive: true });
    const futureSession = {
      ...makeSession({ id: "future-revision", revision: 9, status: "completed", lastSummary: "Durable result", logs: ["steer: retry"] }),
      projectionEpoch: "future-daemon-epoch",
      revisionMetadata: { source: "projection-v2", cursor: 9 },
      messages: [{
        id: "future-message", kind: "user_text", createdAt: "2026-09-07T00:00:00.000Z", text: "retry",
        futureMetadata: { nested: { source: "future-client" } },
      }],
    };
    const filePath = join(sessionsDir, "future-revision.json");
    writeFileSync(filePath, JSON.stringify(futureSession));

    const [loaded] = await store.loadAll();

    expect(loaded).toMatchObject({
      id: "future-revision",
      revision: 9,
      status: "completed",
      lastSummary: "Durable result",
      lastRequest: { source: "steer", text: "retry" },
    });
    const expected = { ...futureSession, lastRequest: { source: "steer", text: "retry" } };
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual(expected);
    await store.loadAll();
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual(expected);
  });

  it("compatibility matrix rollback: loads a journal whose presentation code this daemon does not know", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    const sessionsDir = join(root, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const message = (id: string, presentation: unknown) => ({
      id, kind: "system", createdAt: "2026-09-07T00:00:00.000Z", text: `English fallback ${id}`, presentation,
    });
    writeFileSync(join(sessionsDir, "future-copy.json"), JSON.stringify(makeSession({
      id: "future-copy",
      status: "completed",
      messages: [
        message("unknown-code", { code: "sessionSomethingNewer" }),
        message("malformed-params", { code: "userBashFailed", params: { detail: 42 } }),
        message("known-code", { code: "sessionCancelledByUser" }),
      ],
    } as Partial<PickyAgentSession>)));

    const [loaded] = await store.loadAll();

    expect(loaded?.messages?.map((entry) => ({ id: entry.id, text: entry.text, presentation: entry.presentation }))).toEqual([
      { id: "unknown-code", text: "English fallback unknown-code", presentation: undefined },
      { id: "malformed-params", text: "English fallback malformed-params", presentation: undefined },
      { id: "known-code", text: "English fallback known-code", presentation: { code: "sessionCancelledByUser" } },
    ]);
  });

  it("projects legacy truncated JSON tool previews without rewriting session files", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    const prefix = '{"content":[{"type":"text","text":"';
    const legacyPreview = `${prefix}${"x".repeat(500 - prefix.length - 3)}...`;
    await store.save(makeSession({
      id: "legacy-json-preview",
      tools: [{
        toolCallId: "tool-legacy-json",
        name: "bash",
        status: "failed",
        preview: legacyPreview,
        resultPreview: legacyPreview,
      }],
    }));

    const [loaded] = await store.loadAll();
    const tool = loaded?.tools[0];
    expect(tool?.preview).toBe(legacyPreview);
    expect(tool?.resultPreview).toBe(legacyPreview);
    expect(tool?.resultPreviewTruncated).toBe(true);
    expect(tool?.resultPreviewRepaired).toBe(true);
    expect(tool!.resultJSONPreview!.length).toBeLessThanOrEqual(500);
    expect(() => JSON.parse(tool!.resultJSONPreview!)).not.toThrow();

    const stored = JSON.parse(readFileSync(join(root, "sessions", "legacy-json-preview.json"), "utf8")) as PickyAgentSession;
    expect(stored.tools[0]?.preview).toBe(legacyPreview);
    expect(stored.tools[0]?.resultPreview).toBe(legacyPreview);
    expect(stored.tools[0]?.resultJSONPreview).toBeUndefined();
    expect(stored.tools[0]?.resultPreviewTruncated).toBeUndefined();
    expect(stored.tools[0]?.resultPreviewRepaired).toBeUndefined();
  });

  it("deletes a flat session JSON file", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    await store.save(makeSession({ id: "alpha" }));

    await store.deleteSession("alpha");

    expect(existsSync(join(root, "sessions", "alpha.json"))).toBe(false);
  });

  it("deleteSession is idempotent when no session files exist", async () => {
    const store = new SessionStore(tmpRoot());

    await expect(store.deleteSession("missing")).resolves.toBeUndefined();
  });

  it("deleteSession rejects empty session id", async () => {
    const store = new SessionStore(tmpRoot());

    await expect(store.deleteSession("")).rejects.toThrow(/Invalid sessionId/);
  });

  it("deleteSession rejects \".\" session id", async () => {
    const store = new SessionStore(tmpRoot());

    await expect(store.deleteSession(".")).rejects.toThrow(/Invalid sessionId/);
  });

  it("deleteSession rejects \"..\" session id", async () => {
    const store = new SessionStore(tmpRoot());

    await expect(store.deleteSession("..")).rejects.toThrow(/Invalid sessionId/);
  });

  it("deletes flat JSON and nested scoped directory for a session", async () => {
    const root = tmpRoot();
    const primary = new SessionStore(root);
    await primary.save(makeSession({ id: "pickle-completed", status: "completed" }));
    const scoped = new SessionStore(root, { scopeSessionId: "pickle-completed" });
    await scoped.save(makeSession({ id: "pickle-completed", status: "completed" }));

    await primary.deleteSession("pickle-completed");

    expect(existsSync(join(root, "sessions", "pickle-completed.json"))).toBe(false);
    expect(existsSync(join(root, "sessions", "pickle-completed"))).toBe(false);
  });

  it("loads terminal sessions from scoped child directories", async () => {
    const root = tmpRoot();
    const scoped = new SessionStore(root, { scopeSessionId: "pickle-completed" });
    await scoped.save(makeSession({ id: "pickle-completed", status: "completed" }));

    const all = await new SessionStore(root).loadAll();

    expect(all.map((session) => session.id)).toEqual(["pickle-completed"]);
  });

  it("loads non-archived non-terminal sessions from scoped child directories as blocked recovery candidates", async () => {
    const root = tmpRoot();
    const scoped = new SessionStore(root, { scopeSessionId: "pickle-running" });
    await scoped.save(makeSession({ id: "pickle-running", status: "running", logs: ["pi session: /tmp/pi-session.jsonl"] }));

    const all = await new SessionStore(root).loadAll();

    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id: "pickle-running",
      status: "blocked",
      lastSummary: ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY,
      logs: ["pi session: /tmp/pi-session.jsonl", ORPHANED_CHILD_SESSION_RECOVERY_LOG],
    });
  });

  it("deduplicates flat and scoped child sessions by updatedAt", async () => {
    const root = tmpRoot();
    const primary = new SessionStore(root);
    await primary.save(makeSession({ id: "pickle-dup", status: "completed", title: "Flat", updatedAt: "2026-05-11T10:00:00.000Z" }));
    const scoped = new SessionStore(root, { scopeSessionId: "pickle-dup" });
    await scoped.save(makeSession({ id: "pickle-dup", status: "completed", title: "Nested latest", updatedAt: "2026-05-11T11:00:00.000Z" }));

    const all = await primary.loadAll();

    expect(all.map((session) => [session.id, session.title])).toEqual([["pickle-dup", "Nested latest"]]);
  });
});

describe("SessionStore (child / scoped layout)", () => {
  it("nests session metadata under sessions/<scopeSessionId>/", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root, { scopeSessionId: "pickle-xyz" });
    await store.save(makeSession({ id: "pickle-xyz" }));
    expect(existsSync(join(root, "sessions", "pickle-xyz", "pickle-xyz.json"))).toBe(true);
    expect(existsSync(join(root, "sessions", "pickle-xyz.json"))).toBe(false);
  });

  it("rejects saves for any session id other than the scope", async () => {
    const store = new SessionStore(tmpRoot(), { scopeSessionId: "pickle-xyz" });
    await expect(store.save(makeSession({ id: "session-random" }))).rejects.toThrow(/scoped to pickle-xyz/);
  });

  it("loadAll returns only the scoped session", async () => {
    const root = tmpRoot();
    // Pretend a primary wrote a peer session into the shared sessions/ root; the scoped store
    // must ignore it.
    const primary = new SessionStore(root);
    await primary.save(makeSession({ id: "peer-from-primary" }));
    const scoped = new SessionStore(root, { scopeSessionId: "pickle-xyz" });
    await scoped.save(makeSession({ id: "pickle-xyz" }));
    const all = await scoped.loadAll();
    expect(all.map((session) => session.id)).toEqual(["pickle-xyz"]);
  });

  it("scopeSessionId with slashes is sanitized so it cannot escape sessions/", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root, { scopeSessionId: "../escape" });
    await store.save(makeSession({ id: "../escape" }));
    // safeName replaces every non-[a-zA-Z0-9._-] character with "_". `../escape` -> `.._escape`.
    expect(existsSync(join(root, "sessions", ".._escape", ".._escape.json"))).toBe(true);
  });

  it("rejects degenerate dot scopeSessionId values that would resolve to the parent directory", () => {
    expect(() => new SessionStore(tmpRoot(), { scopeSessionId: "." })).toThrow(/Invalid scopeSessionId/);
    expect(() => new SessionStore(tmpRoot(), { scopeSessionId: ".." })).toThrow(/Invalid scopeSessionId/);
    expect(() => new SessionStore(tmpRoot(), { scopeSessionId: "" })).toThrow(/Invalid scopeSessionId/);
  });
});

describe("SessionStore read-only detail lookup", () => {
  it("reads fresh scoped metadata without migration writes or orphan recovery", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    const dir = join(root, "sessions", "child"); mkdirSync(dir, { recursive: true });
    const path = join(dir, "child.json");
    const { revision: _revision, ...legacy } = makeSession({ id: "child", status: "running", piSessionFilePath: "/old" });
    const raw = JSON.stringify(legacy); writeFileSync(path, raw);
    expect(await store.loadReadOnly("child")).toMatchObject({ id: "child", status: "running", revision: 0 });
    expect(readFileSync(path, "utf8")).toBe(raw);
    writeFileSync(path, JSON.stringify({ ...legacy, piSessionFilePath: "/new" }));
    expect((await store.loadReadOnly("child"))?.piSessionFilePath).toBe("/new");
    expect(await store.loadReadOnly("../child")).toBeUndefined();
    expect(await new SessionStore(root, { scopeSessionId: "other" }).loadReadOnly("child")).toBeUndefined();
  });
});

describe("SessionStore metadata-only rewrites", () => {
  it("rewrites the scoped file it read and keeps fields it never parsed", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    const dir = join(root, "sessions", "child"); mkdirSync(dir, { recursive: true });
    const path = join(dir, "child.json");
    writeFileSync(path, JSON.stringify({ ...makeSession({ id: "child", status: "completed" }), futureClientField: { keep: true } }));

    const record = (await store.readStoredSession("child"))!;
    await store.writeStoredSession(record, { title: "Renamed", revision: 9 });

    const persisted = JSON.parse(readFileSync(path, "utf8"));
    expect(persisted).toMatchObject({ id: "child", title: "Renamed", revision: 9, status: "completed", futureClientField: { keep: true } });
    expect(existsSync(join(root, "sessions", "child.json"))).toBe(false);
  });

  it("refuses a record aimed at a file that is not one of the session's own", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    await store.save(makeSession({ id: "owned" }));
    const record = (await store.readStoredSession("owned"))!;

    await expect(store.writeStoredSession({ ...record, path: join(root, "picky.json") }, { title: "Hijacked" }))
      .rejects.toThrow(/outside its session files/);
    await expect(store.writeStoredSession({ ...record, path: join(root, "sessions", "other.json") }, { title: "Hijacked" }))
      .rejects.toThrow(/outside its session files/);
    expect(existsSync(join(root, "sessions", "other.json"))).toBe(false);
  });

  it("refuses a patch that would rewrite the stored session id", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    await store.save(makeSession({ id: "owned", title: "Original" }));
    const record = (await store.readStoredSession("owned"))!;

    await expect(store.writeStoredSession(record, { id: "stolen", title: "Renamed" })).rejects.toThrow(/change stored session id/);
    expect(JSON.parse(readFileSync(join(root, "sessions", "owned.json"), "utf8"))).toMatchObject({ id: "owned", title: "Original" });
  });

  it("does not turn a primary read into a write of the child file", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    const child = new SessionStore(root, { scopeSessionId: "child" });
    await child.save(makeSession({ id: "child", status: "completed", title: "Child" }));
    const childPath = join(root, "sessions", "child", "child.json");
    const before = readFileSync(childPath, "utf8");
    await store.readStoredSession("child");
    await store.loadReadOnly("child");
    await store.loadAll();
    expect(readFileSync(childPath, "utf8")).toBe(before);
    expect(existsSync(join(root, "sessions", "child.json"))).toBe(false);
  });

  it("blocks full primary saves after offline adoption without preventing the child from writing", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    const child = new SessionStore(root, { scopeSessionId: "child" });
    await child.save(makeSession({ id: "child", status: "completed", title: "Child" }));
    const record = (await store.readStoredSession("child"))!;
    store.protectAdoptedScopedSession(record);
    await store.writeStoredSession(record, { title: "Renamed", titleOrigin: "user", revision: 9 });
    await child.save(makeSession({ id: "child", status: "completed", title: "Fresh child state", revision: 50 }));
    await expect(store.save(makeSession({ id: "child", title: "Stale primary state" }))).rejects.toThrow("owning child daemon");
    expect(await child.loadReadOnly("child")).toMatchObject({ title: "Fresh child state", revision: 50 });
    expect(existsSync(join(root, "sessions", "child.json"))).toBe(false);
  });
});

describe("SessionStore primary writes each session in place", () => {
  it("saves a loaded child session to its scoped file and creates no flat copy", async () => {
    const root = tmpRoot();
    await new SessionStore(root, { scopeSessionId: "child" }).save(makeSession({ id: "child", status: "completed", title: "Before" }));
    const primary = new SessionStore(root);
    const [loaded] = await primary.loadAll();

    await primary.save({ ...loaded!, title: "After the primary ran it", revision: 7 });

    expect(readdirSync(join(root, "sessions"))).toEqual(["child"]);
    expect(JSON.parse(readFileSync(join(root, "sessions", "child", "child.json"), "utf8"))).toMatchObject({ title: "After the primary ran it", revision: 7 });
    expect((await primary.loadAll()).map((session) => session.title)).toEqual(["After the primary ran it"]);
  });

  it("writes into a scoped folder that exists without its session file, never beside it", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, "sessions", "child"), { recursive: true });
    await new SessionStore(root).save(makeSession({ id: "child", status: "completed" }));
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["child"]);
    expect(existsSync(join(root, "sessions", "child", "child.json"))).toBe(true);
  });

  it("keeps writing a session without a scoped home flat", async () => {
    const root = tmpRoot();
    const primary = new SessionStore(root);
    await primary.save(makeSession({ id: "mine", title: "One" }));
    await primary.save(makeSession({ id: "mine", title: "Two" }));
    expect(readdirSync(join(root, "sessions"))).toEqual(["mine.json"]);
    expect(JSON.parse(readFileSync(join(root, "sessions", "mine.json"), "utf8")).title).toBe("Two");
  });

  it("a child that deletes its session leaves nothing of it for the primary to clean up, and touches no other session", async () => {
    const root = tmpRoot();
    // An old flat copy the startup cleanup left in place, and a quarantined copy next to the session file.
    await new SessionStore(root).save(makeSession({ id: "child", status: "completed" }));
    const child = new SessionStore(root, { scopeSessionId: "child" });
    await child.save(makeSession({ id: "child", status: "completed" }));
    writeFileSync(join(root, "sessions", "child", "child.json.corrupt-1761102000000"), "{");
    await new SessionStore(root, { scopeSessionId: "other" }).save(makeSession({ id: "other", status: "completed" }));

    await child.deleteSession("child");

    expect(readdirSync(join(root, "sessions"))).toEqual(["other"]);
    expect(existsSync(join(root, "sessions", "other", "other.json"))).toBe(true);
  });

  it("deleting a child session through the primary removes its one home", async () => {
    const root = tmpRoot();
    await new SessionStore(root, { scopeSessionId: "child" }).save(makeSession({ id: "child", status: "completed" }));
    const primary = new SessionStore(root);
    await primary.save(makeSession({ id: "child", status: "completed", title: "Saved in place" }));
    await primary.deleteSession("child");
    expect(readdirSync(join(root, "sessions"))).toEqual([]);
  });
});

describe("SessionStore: session files that still carry childGeneration in a release approval", () => {
  // Older builds stored the approval with a `childGeneration` nothing read. The approval schema is strict, so a file
  // that kept the key would be quarantined and its Pickle would vanish from the dock.
  const approvalOf = (id: string) => ({ operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 });
  const legacyFile = (id: string) => ({
    ...makeSession({ id, status: "completed", archived: true, asyncArchiveIntentId: "intent-1" }),
    asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: { ...approvalOf(id), childGeneration: 4 } },
    asyncControlJournal: [{
      fingerprint: "fp",
      result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: { ...approvalOf(id), childGeneration: 4 } },
    }],
  });
  const seed = (root: string): void => {
    mkdirSync(join(root, "sessions", "child-1"), { recursive: true });
    writeFileSync(join(root, "sessions", "flat-1.json"), JSON.stringify(legacyFile("flat-1")));
    writeFileSync(join(root, "sessions", "child-1", "child-1.json"), JSON.stringify(legacyFile("child-1")));
  };
  const quarantined = (root: string): string[] => [
    ...readdirSync(join(root, "sessions")),
    ...readdirSync(join(root, "sessions", "child-1")),
  ].filter((name) => name.includes(".corrupt-"));

  it("loads flat and child-home files with their prepared release and journal intact, and quarantines nothing", async () => {
    const root = tmpRoot();
    seed(root);

    const primary = await new SessionStore(root).loadAll();
    const child = await new SessionStore(root, { scopeSessionId: "child-1" }).loadAll();

    expect(primary.map((session) => session.id).sort()).toEqual(["child-1", "flat-1"]);
    expect(child.map((session) => session.id)).toEqual(["child-1"]);
    for (const session of [...primary, ...child]) {
      expect(session.asyncControl?.releasePrepared).toEqual(approvalOf(session.id));
      expect(session.asyncControlJournal?.[0]?.result.releaseApproval).toEqual(approvalOf(session.id));
    }
    expect(quarantined(root)).toEqual([]);
  });

  it("reads such a file through the read-only and stored-record paths too", async () => {
    const root = tmpRoot();
    seed(root);
    const store = new SessionStore(root);

    expect((await store.loadReadOnly("flat-1"))?.asyncControl?.releasePrepared).toEqual(approvalOf("flat-1"));
    expect((await store.readStoredSession("child-1"))?.session.asyncControl?.releasePrepared).toEqual(approvalOf("child-1"));
    expect(quarantined(root)).toEqual([]);
  });

  it("rewrites the flat file without the key, and leaves other fields as they were", async () => {
    const root = tmpRoot();
    seed(root);

    await new SessionStore(root).loadAll();

    const rewritten = JSON.parse(readFileSync(join(root, "sessions", "flat-1.json"), "utf8"));
    expect(rewritten.asyncControl.releasePrepared).toEqual(approvalOf("flat-1"));
    expect(rewritten.asyncControlJournal[0].result.releaseApproval).toEqual(approvalOf("flat-1"));
    expect(rewritten.asyncControlJournal[0].fingerprint).toBe("fp");
  });
});

describe("SessionStore.consolidateFlatCopies", () => {
  const NOW = new Date("2026-10-22T03:00:00.000Z");
  const backupDirectory = (root: string) => join(root, "backups", `${FLAT_COPY_BACKUP_PREFIX}2026-10-22`);

  /** A scoped child file and a flat copy of the same session, the pair older primaries left. */
  async function pair(root: string, id: string, flat: Partial<PickyAgentSession>, scoped: Partial<PickyAgentSession>): Promise<void> {
    await new SessionStore(root).save(makeSession({ id, status: "completed", ...flat }));
    await new SessionStore(root, { scopeSessionId: id }).save(makeSession({ id, status: "completed", ...scoped }));
  }

  /** Release evidence that `hasQuiescentReleasedAsyncOwner` accepts; `intact: false` removes the approval. */
  function released(id: string, overrides: Partial<PickyAgentSession> = {}, intact = true): PickyAgentSession {
    const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
    const session = makeSession({
      id, status: "completed", archived: true, asyncArchiveIntentId: "intent-1",
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 3, canReleaseRuntime: true },
      asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], ...(intact ? { releasePrepared: approval } : {}) },
      asyncControlJournal: [{ fingerprint: "fp", result: { type: "asyncTaskCommandResult", requestId: "request-1", sessionId: id, daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", workRevision: 3, controlGeneration: 2, operationId: "op-1", outcome: "settled", releaseApproval: approval } }],
      ...overrides,
    });
    expect(hasQuiescentReleasedAsyncOwner(session)).toBe(intact);
    return session;
  }

  const scopedFile = (root: string, id: string) => join(root, "sessions", id, `${id}.json`);
  const titleOf = (root: string, id: string) => JSON.parse(readFileSync(scopedFile(root, id), "utf8")).title;

  it("keeps the copy whose release evidence is intact even when the other one is newer", async () => {
    const root = tmpRoot();
    await new SessionStore(root).save(released("a", { title: "flat, intact", updatedAt: "2026-05-01T00:00:00.000Z" }));
    await new SessionStore(root, { scopeSessionId: "a" }).save(released("a", { title: "scoped, newer but evidence gone", updatedAt: "2026-06-01T00:00:00.000Z" }, false));
    await new SessionStore(root).save(released("b", { title: "flat, newer but evidence gone", updatedAt: "2026-06-01T00:00:00.000Z" }, false));
    await new SessionStore(root, { scopeSessionId: "b" }).save(released("b", { title: "scoped, intact", updatedAt: "2026-05-01T00:00:00.000Z" }));

    const results = await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(results.map((result) => [result.sessionId, result.outcome]).sort()).toEqual([["a", "promoted-flat"], ["b", "kept-scoped"]]);
    expect(titleOf(root, "a")).toBe("flat, intact");
    expect(titleOf(root, "b")).toBe("scoped, intact");
  });

  it("keeps the newer copy, and the scoped file on a tie", async () => {
    const root = tmpRoot();
    await pair(root, "flat-newer", { title: "flat", updatedAt: "2026-06-02T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-01T00:00:00.000Z" });
    await pair(root, "scoped-newer", { title: "flat", updatedAt: "2026-06-01T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-02T00:00:00.000Z" });
    await pair(root, "tie", { title: "flat", updatedAt: "2026-06-01T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-01T00:00:00.000Z" });

    const logged: string[] = [];
    await new SessionStore(root).consolidateFlatCopies({ now: NOW, log: (result) => logged.push(`${result.sessionId}: ${result.outcome} (${result.reason})`) });

    expect([titleOf(root, "flat-newer"), titleOf(root, "scoped-newer"), titleOf(root, "tie")]).toEqual(["flat", "scoped", "scoped"]);
    expect(logged.sort()).toEqual([
      "flat-newer: promoted-flat (flat copy is newer)",
      "scoped-newer: kept-scoped (scoped copy is newer)",
      "tie: kept-scoped (same updatedAt, scoped copy kept)",
    ]);
  });

  it("moves a flat copy into a scoped folder that has no session file", async () => {
    const root = tmpRoot();
    await new SessionStore(root).save(makeSession({ id: "hollow", status: "completed", title: "Only copy" }));
    mkdirSync(join(root, "sessions", "hollow"));

    const [result] = await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(result).toMatchObject({ sessionId: "hollow", outcome: "moved-flat-into-scoped" });
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["hollow"]);
    expect(titleOf(root, "hollow")).toBe("Only copy");
    expect(existsSync(join(root, "backups"))).toBe(false);
  });

  it("moves the flat copy out of sessions/ into a dated backup folder and leaves one copy for loadAll", async () => {
    const root = tmpRoot();
    await pair(root, "kept", { title: "flat", updatedAt: "2026-06-02T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-01T00:00:00.000Z" });
    const flatText = readFileSync(join(root, "sessions", "kept.json"), "utf8");
    const store = new SessionStore(root);

    const [result] = await store.consolidateFlatCopies({ now: NOW });

    expect(readdirSync(join(root, "sessions"))).toEqual(["kept"]);
    expect(readdirSync(backupDirectory(root))).toEqual(["kept.json"]);
    expect(result!.backupPath).toBe(join(backupDirectory(root), "kept.json"));
    expect(readFileSync(join(backupDirectory(root), "kept.json"), "utf8")).toBe(flatText);
    expect((await store.loadAll()).map((session) => session.title)).toEqual(["flat"]);
    // The backup folder is not under sessions/, so a primary that predates this cleanup never reads it as a session.
    expect(existsSync(join(root, "sessions", "backups"))).toBe(false);
  });

  it("does nothing on a second start", async () => {
    const root = tmpRoot();
    await pair(root, "again", { title: "flat", updatedAt: "2026-06-02T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-01T00:00:00.000Z" });
    await new SessionStore(root).consolidateFlatCopies({ now: NOW });
    const before = [readFileSync(scopedFile(root, "again"), "utf8"), readdirSync(backupDirectory(root)).join()];

    expect(await new SessionStore(root).consolidateFlatCopies({ now: NOW })).toEqual([]);

    expect([readFileSync(scopedFile(root, "again"), "utf8"), readdirSync(backupDirectory(root)).join()]).toEqual(before);
  });

  it("finishes after a crash between writing the winner and moving the flat copy, losing neither copy", async () => {
    const root = tmpRoot();
    await pair(root, "crash", { title: "flat winner", updatedAt: "2026-06-02T00:00:00.000Z" }, { title: "scoped loser", updatedAt: "2026-06-01T00:00:00.000Z" });
    // A regular file where the backup folder belongs: the winner is written, then the move fails.
    writeFileSync(join(root, "backups"), "in the way");

    const [first] = await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(first).toMatchObject({ sessionId: "crash", outcome: "left-in-place" });
    // The log says what happened: the winner is written, the flat copy is still there. Never "both copies left in place".
    expect(first!.reason).toContain("written to the scoped file");
    expect(first!.reason).toContain("flat copy is still in sessions/");
    expect(first!.reason).not.toMatch(/both copies/);
    expect(titleOf(root, "crash")).toBe("flat winner");
    expect(existsSync(join(root, "sessions", "crash.json"))).toBe(true);

    rmSync(join(root, "backups"));
    const [second] = await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(second).toMatchObject({ sessionId: "crash", outcome: "kept-scoped" });
    expect(titleOf(root, "crash")).toBe("flat winner");
    expect(JSON.parse(readFileSync(join(backupDirectory(root), "crash.json"), "utf8")).title).toBe("flat winner");
    expect(readdirSync(join(root, "sessions"))).toEqual(["crash"]);
  });

  it("leaves both copies in place when either file is unreadable", async () => {
    const root = tmpRoot();
    await pair(root, "bad-flat", { title: "flat" }, { title: "scoped" });
    await pair(root, "bad-scoped", { title: "flat" }, { title: "scoped" });
    writeFileSync(join(root, "sessions", "bad-flat.json"), "{ not json");
    writeFileSync(scopedFile(root, "bad-scoped"), "{ not json");

    const results = await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(results.map((result) => [result.sessionId, result.outcome]).sort()).toEqual([["bad-flat", "left-in-place"], ["bad-scoped", "left-in-place"]]);
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["bad-flat", "bad-flat.json", "bad-scoped", "bad-scoped.json"]);
    expect(readFileSync(join(root, "sessions", "bad-flat.json"), "utf8")).toBe("{ not json");
    expect(existsSync(join(root, "backups"))).toBe(false);
  });

  it("leaves a session whose child is running untouched, and ignores sessions without a pair", async () => {
    const root = tmpRoot();
    await pair(root, "running", { title: "flat", updatedAt: "2026-06-02T00:00:00.000Z" }, { title: "scoped", updatedAt: "2026-06-01T00:00:00.000Z" });
    await new SessionStore(root).save(makeSession({ id: "flat-only" }));
    await new SessionStore(root, { scopeSessionId: "scoped-only" }).save(makeSession({ id: "scoped-only", status: "completed" }));

    const results = await new SessionStore(root).consolidateFlatCopies({ now: NOW, skipSessionIds: new Set(["running"]) });

    expect(results.map((result) => [result.sessionId, result.outcome])).toEqual([["running", "skipped-running"]]);
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["flat-only.json", "running", "running.json", "scoped-only"]);
    expect(titleOf(root, "running")).toBe("scoped");
  });

  it("is a no-op for a child's scoped store and when there is no sessions folder", async () => {
    const root = tmpRoot();
    expect(await new SessionStore(root).consolidateFlatCopies()).toEqual([]);
    await pair(root, "child", { title: "flat" }, { title: "scoped" });
    expect(await new SessionStore(root, { scopeSessionId: "child" }).consolidateFlatCopies()).toEqual([]);
    expect(existsSync(join(root, "sessions", "child.json"))).toBe(true);
  });
});

describe("loading while a child owns a session", () => {
  it("does not read, migrate, or quarantine the files of a skipped session, and loads the others", async () => {
    const root = tmpRoot();
    // The flat leftover comes first: once the child's folder exists the primary writes in place, not flat.
    await new SessionStore(root).save(makeSession({ id: "child-owned", title: "flat leftover" }));
    await new SessionStore(root, { scopeSessionId: "child-owned" }).save(makeSession({ id: "child-owned", title: "child's" }));
    await new SessionStore(root).save(makeSession({ id: "flat-corrupt" }));
    writeFileSync(join(root, "sessions", "flat-corrupt.json"), "{ not json");
    await new SessionStore(root).save(makeSession({ id: "other", title: "other" }));
    const before = [readFileSync(join(root, "sessions", "child-owned", "child-owned.json"), "utf8"), readFileSync(join(root, "sessions", "child-owned.json"), "utf8")];

    const skipped = await new SessionStore(root).loadAll({ skipSessionIds: new Set(["child-owned", "flat-corrupt"]) });

    expect(skipped.map((session) => session.id)).toEqual(["other"]);
    expect([readFileSync(join(root, "sessions", "child-owned", "child-owned.json"), "utf8"), readFileSync(join(root, "sessions", "child-owned.json"), "utf8")]).toEqual(before);
    // A corrupt file of a skipped session is not quarantined (renamed) either.
    expect(readdirSync(join(root, "sessions")).sort()).toEqual(["child-owned", "child-owned.json", "flat-corrupt.json", "other.json"]);
  });
});

describe("flat copy backups", () => {
  const NOW = new Date("2026-10-22T03:00:00.000Z");
  const backupDirectory = (root: string, date: string) => join(root, "backups", `${FLAT_COPY_BACKUP_PREFIX}${date}`);

  async function retire(root: string, id: string): Promise<void> {
    await new SessionStore(root).save(makeSession({ id, status: "completed", title: `${id} flat`, updatedAt: "2026-06-02T00:00:00.000Z" }));
    await new SessionStore(root, { scopeSessionId: id }).save(makeSession({ id, status: "completed", title: `${id} scoped`, updatedAt: "2026-06-01T00:00:00.000Z" }));
  }

  it("deleting a session also removes its retired copies from every backup folder, and leaves other sessions' copies", async () => {
    const root = tmpRoot();
    await retire(root, "doomed");
    await retire(root, "kept");
    const store = new SessionStore(root);
    await store.consolidateFlatCopies({ now: NOW });
    // An earlier backup folder, and a copy whose name was taken (moved aside under a suffix).
    mkdirSync(backupDirectory(root, "2026-09-01"), { recursive: true });
    writeFileSync(join(backupDirectory(root, "2026-09-01"), "doomed.json"), "{}");
    writeFileSync(join(backupDirectory(root, "2026-10-22"), "doomed.json.1761102000000-ab12cd34"), "{}");
    writeFileSync(join(backupDirectory(root, "2026-09-01"), "doomed-twin.json"), "{}");

    await store.deleteSession("doomed");

    expect(readdirSync(backupDirectory(root, "2026-10-22"))).toEqual(["kept.json"]);
    expect(readdirSync(backupDirectory(root, "2026-09-01"))).toEqual(["doomed-twin.json"]);
    expect(existsSync(join(root, "sessions", "doomed"))).toBe(false);
  });

  it("deleting a session without any backups folder succeeds", async () => {
    const root = tmpRoot();
    await new SessionStore(root).save(makeSession({ id: "plain" }));
    await new SessionStore(root).deleteSession("plain");
    expect(existsSync(join(root, "sessions", "plain.json"))).toBe(false);
  });

  it("prunes whole backup folders older than 30 days at startup, and nothing else under backups/", async () => {
    const root = tmpRoot();
    for (const date of ["2026-09-01", "2026-09-21", "2026-09-22", "2026-10-22"]) {
      mkdirSync(backupDirectory(root, date), { recursive: true });
      writeFileSync(join(backupDirectory(root, date), "s.json"), "{}");
    }
    mkdirSync(join(root, "backups", "something-else"), { recursive: true });
    writeFileSync(join(root, "backups", "note.txt"), "keep");

    const removed = await new SessionStore(root).pruneFlatCopyBackups(NOW.getTime());

    // 2026-09-21 ended 30 days and 3 hours before NOW; 2026-09-22 ended 29 days and 3 hours before it.
    expect(removed.map((path) => path.split("/").pop()).sort()).toEqual([`${FLAT_COPY_BACKUP_PREFIX}2026-09-01`, `${FLAT_COPY_BACKUP_PREFIX}2026-09-21`]);
    expect(readdirSync(join(root, "backups")).sort()).toEqual(["note.txt", `${FLAT_COPY_BACKUP_PREFIX}2026-09-22`, `${FLAT_COPY_BACKUP_PREFIX}2026-10-22`, "something-else"]);
  });

  it("the startup call (consolidateFlatCopies) prunes old backup folders even when there is no pair to consolidate", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, "sessions"), { recursive: true });
    mkdirSync(backupDirectory(root, "2026-08-01"), { recursive: true });
    mkdirSync(backupDirectory(root, "2026-10-01"), { recursive: true });

    await new SessionStore(root).consolidateFlatCopies({ now: NOW });

    expect(readdirSync(join(root, "backups"))).toEqual([`${FLAT_COPY_BACKUP_PREFIX}2026-10-01`]);
  });

  it("a child's scoped store prunes nothing", async () => {
    const root = tmpRoot();
    mkdirSync(backupDirectory(root, "2026-01-01"), { recursive: true });
    expect(await new SessionStore(root, { scopeSessionId: "child" }).pruneFlatCopyBackups(NOW.getTime())).toEqual([]);
    expect(existsSync(backupDirectory(root, "2026-01-01"))).toBe(true);
  });
});

describe("SessionStore corrupt data preservation", () => {
  const corruptSiblings = (dir: string, prefix: string) => readdirSync(dir).filter((name) => name.startsWith(`${prefix}.corrupt-`));

  it("moves a corrupt picky.json aside and starts from an empty state", async () => {
    const root = tmpRoot();
    writeFileSync(join(root, "picky.json"), "{ not json");
    const store = new SessionStore(root);

    expect(await store.loadMainAgentState()).toEqual({ messages: [] });

    expect(existsSync(join(root, "picky.json"))).toBe(false);
    const [preserved] = corruptSiblings(root, "picky.json");
    expect(preserved).toBeDefined();
    expect(readFileSync(join(root, preserved!), "utf8")).toBe("{ not json");

    // A later save must not clobber the preserved copy.
    await store.saveMainAgentState({ messages: [] });
    expect(readFileSync(join(root, preserved!), "utf8")).toBe("{ not json");
  });

  it("moves a picky.json that fails schema validation aside", async () => {
    const root = tmpRoot();
    writeFileSync(join(root, "picky.json"), JSON.stringify({ messages: "nope" }));

    expect(await new SessionStore(root).loadMainAgentState()).toEqual({ messages: [] });

    expect(corruptSiblings(root, "picky.json")).toHaveLength(1);
  });

  it("keeps a missing picky.json quiet", async () => {
    const root = tmpRoot();
    expect(await new SessionStore(root).loadMainAgentState()).toEqual({ messages: [] });
    expect(readdirSync(root)).toEqual([]);
  });

  it("loads the healthy session and preserves the corrupt session file", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    await store.save(makeSession({ id: "healthy" }));
    const sessionsDir = join(root, "sessions");
    writeFileSync(join(sessionsDir, "broken.json"), JSON.stringify({ id: "broken", status: 42 }));

    const loaded = await store.loadAll();

    expect(loaded.map((session) => session.id)).toEqual(["healthy"]);
    expect(existsSync(join(sessionsDir, "broken.json"))).toBe(false);
    const [preserved] = corruptSiblings(sessionsDir, "broken.json");
    expect(JSON.parse(readFileSync(join(sessionsDir, preserved!), "utf8"))).toEqual({ id: "broken", status: 42 });
    // The preserved copy is not picked up as a session on the next start.
    expect((await store.loadAll()).map((session) => session.id)).toEqual(["healthy"]);
  });

  it("preserves a corrupt scoped child session file next to its original location", async () => {
    const root = tmpRoot();
    const nestedDir = join(root, "sessions", "child-1");
    mkdirSync(nestedDir, { recursive: true });
    writeFileSync(join(nestedDir, "child-1.json"), "garbage");

    expect(await new SessionStore(root).loadAll()).toEqual([]);

    expect(corruptSiblings(nestedDir, "child-1.json")).toHaveLength(1);
  });

  it("leaves no temp file behind when a write fails", async () => {
    const root = tmpRoot();
    const store = new SessionStore(root);
    // A directory sitting at the target path makes the final rename fail.
    mkdirSync(join(root, "sessions", "blocked.json"), { recursive: true });

    await expect(store.save(makeSession({ id: "blocked" }))).rejects.toThrow();

    expect(readdirSync(join(root, "sessions")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("corrupt copy retention", () => {
  it("removes quarantined copies older than 30 days and keeps newer ones and real session files", async () => {
    const root = tmpRoot();
    const now = Date.parse("2026-11-20T00:00:00.000Z");
    const day = 24 * 60 * 60 * 1000;
    const sessions = join(root, "sessions");
    mkdirSync(join(sessions, "nested-1"), { recursive: true });
    const oldStamp = now - 31 * day;
    const newStamp = now - 2 * day;
    const files = {
      oldState: join(root, `picky.json.corrupt-${oldStamp}`),
      newState: join(root, `picky.json.corrupt-${newStamp}`),
      oldFlat: join(sessions, `a.json.corrupt-${oldStamp}`),
      oldNested: join(sessions, "nested-1", `b.json.corrupt-${oldStamp}`),
      session: join(sessions, "c.json"),
    };
    for (const file of Object.values(files)) writeFileSync(file, "{");

    const removed = await new SessionStore(root).pruneCorruptCopies(now);

    expect(removed.sort()).toEqual([files.oldFlat, files.oldNested, files.oldState].sort());
    expect(existsSync(files.newState)).toBe(true);
    expect(existsSync(files.session)).toBe(true);
  });
});
