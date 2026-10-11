import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, SessionStore } from "./session-store.js";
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
    for (const [id, log, lastRequest] of sources) {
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

  it("does not turn a primary read into ownership of the child file", async () => {
    const root = tmpRoot(); const store = new SessionStore(root);
    const child = new SessionStore(root, { scopeSessionId: "child" });
    await child.save(makeSession({ id: "child", status: "completed", title: "Child" }));
    await store.readStoredSession("child");
    await store.loadAll();
    await child.save(makeSession({ id: "child", status: "completed", title: "Fresh child state", revision: 50 }));
    await store.save(makeSession({ id: "child", status: "completed", title: "Stale primary state" }));
    expect(await child.loadReadOnly("child")).toMatchObject({ title: "Fresh child state", revision: 50 });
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
