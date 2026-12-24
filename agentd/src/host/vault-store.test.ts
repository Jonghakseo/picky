/**
 * What `picky.db` keeps of the Vault across a Host's versions (docs/vault-implementation.md 10.3): a database from the first round gains
 * the login columns without losing an item or a use record, and a login's one-time code settings survive a reopen.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTestDir } from "../__tests__/test-dir.js";
import { PickyDatabase } from "./picky-db.js";
import { VaultStore } from "./vault-store.js";

const AT = Date.parse("2026-11-14T02:00:00.000Z");
const dirs: string[] = [];
const open: PickyDatabase[] = [];
/** The store of a file whose database the test leaves open. */
function openStore(file: string): VaultStore {
  const database = new PickyDatabase(file);
  open.push(database);
  return new VaultStore(database);
}
afterEach(() => {
  for (const database of open.splice(0)) database.close();
  for (const dir of dirs.splice(0)) removeTestDir(dir);
});

describe("the Vault's tables", () => {
  it("take a database from the first round as it is: its token and its use records stay, and a login can be added", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const file = path.join(dir, "picky.db");
    const first = new PickyDatabase(file);
    first.db.prepare(`INSERT INTO vault_items (id, name, name_key, kind, target, enabled, subject, approval, notify_seconds, created_at, updated_at)
      VALUES ('t1', 'Sentry API', 'sentry api', 'token', ?, 1, 'both', 'ask', 5, ?, ?)`).run(JSON.stringify({ hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }), AT, AT);
    new VaultStore(first).recordUse({ itemId: "t1", itemName: "Sentry API", requester: { kind: "main", sessionId: "picky" }, target: "GET sentry.io/", approval: "direct", outcome: "used" }, AT);
    // The state of a file the first round wrote: no `otp` column, and the migration that adds it not yet recorded.
    first.db.exec("ALTER TABLE vault_items DROP COLUMN otp; ALTER TABLE vault_uses DROP COLUMN secrets; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 25;");
    first.close();

    const reopened = new PickyDatabase(file);
    const store = new VaultStore(reopened);
    expect(store.get("t1")).toMatchObject({ kind: "token", name: "Sentry API", target: { hosts: ["sentry.io"] } });
    expect(store.listUses({ limit: 10 })).toMatchObject([{ route: "http", outcome: "used" }]);
    store.insert({ id: "l1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me" }, enabled: true, subject: "both", approval: "ask", notifySeconds: 5, createdAt: new Date(AT).toISOString(), updatedAt: new Date(AT).toISOString() });
    reopened.close();

    const again = openStore(file);
    expect(again.get("l1")).toMatchObject({ kind: "login", target: { hosts: ["github.com"], username: "me" } });
    expect(again.get("l1")).not.toHaveProperty("otp");
  });

  it("take a database from before a Task's name was kept: its use records stay as they were, and a new one keeps the name", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const file = path.join(dir, "picky.db");
    const first = new PickyDatabase(file);
    const use = { itemId: "i", itemName: "Sentry API", target: "GET sentry.io/", approval: "direct" as const, outcome: "used" as const };
    new VaultStore(first).recordUse({ ...use, requester: { kind: "main", sessionId: "picky", label: "Picky" } }, AT);
    // The file as migration 27 left it.
    first.db.exec("ALTER TABLE vault_uses DROP COLUMN requester_task; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 28;");
    first.close();

    const reopened = new PickyDatabase(file);
    const store = new VaultStore(reopened);
    store.recordUse({ ...use, requester: { kind: "main", sessionId: "picky", label: "Picky", task: "가격 조사" } }, AT + 1);
    expect(store.listUses({ itemId: "i", limit: 10 }).map((row) => row.requester)).toEqual([
      { kind: "main", sessionId: "picky", label: "Picky", task: "가격 조사" },
      { kind: "main", sessionId: "picky", label: "Picky" },
    ]);
    reopened.close();
  });

  it("take a database from before an item had a note: its items stay without one, and a note is kept across a reopen and removed again", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const file = path.join(dir, "picky.db");
    const first = new PickyDatabase(file);
    const now = new Date(AT).toISOString();
    const token = { kind: "token" as const, target: { hosts: [], header: "Authorization", prefix: "Bearer " }, enabled: true, subject: "both" as const, approval: "notify" as const, notifySeconds: 5, createdAt: now, updatedAt: now };
    new VaultStore(first).insert({ ...token, id: "old", name: "Old" });
    // The file as migration 28 left it.
    first.db.exec("ALTER TABLE vault_items DROP COLUMN note; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 29;");
    first.close();

    const reopened = new PickyDatabase(file);
    const store = new VaultStore(reopened);
    expect(store.get("old")).toMatchObject({ name: "Old" });
    expect(store.get("old")).not.toHaveProperty("note");
    store.insert({ ...token, id: "new", name: "New", note: "영상 나레이션을 만들 때" });
    store.update({ ...store.get("old")!, note: "배포할 때" });
    reopened.close();

    const again = openStore(file);
    expect(again.get("new")?.note).toBe("영상 나레이션을 만들 때");
    expect(again.get("old")?.note).toBe("배포할 때");
    const { note: _removed, ...withoutNote } = again.get("old")!;
    again.update(withoutNote);
    expect(again.get("old")).not.toHaveProperty("note");
  });

  it("take a database from before the import source: its items stay without a source, and a new one keeps its source across a reopen", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const file = path.join(dir, "picky.db");
    const first = new PickyDatabase(file);
    const now = new Date(AT).toISOString();
    const login = { kind: "login" as const, target: { hosts: ["github.com"], username: "me" }, enabled: false, subject: "both" as const, approval: "ask" as const, notifySeconds: 5, createdAt: now, updatedAt: now };
    new VaultStore(first).insert({ ...login, id: "old", name: "Old" });
    // The file as migration 26 left it.
    first.db.exec("ALTER TABLE vault_items DROP COLUMN source; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 27;");
    expect(first.version()).toBe(26);
    first.close();

    const reopened = new PickyDatabase(file);
    expect(reopened.version()).toBeGreaterThanOrEqual(27);
    const store = new VaultStore(reopened);
    expect(store.get("old")).toMatchObject({ name: "Old", kind: "login" });
    expect(store.get("old")).not.toHaveProperty("source");
    store.insert({ ...login, id: "new", name: "New", source: { kind: "chrome", label: "개인" } });
    reopened.close();

    const again = openStore(file);
    expect(again.get("new")?.source).toEqual({ kind: "chrome", label: "개인" });
    expect(again.get("old")).not.toHaveProperty("source");
  });

  it("keep a login's one-time code settings, and its browser uses with their route", () => {
    const database = new PickyDatabase(":memory:");
    const store = new VaultStore(database);
    const now = new Date(AT).toISOString();
    store.insert({ id: "l1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me" }, enabled: true, subject: "both", approval: "ask", notifySeconds: 5, createdAt: now, updatedAt: now, otp: { approval: "notify", notifySeconds: 9, askTimeoutSeconds: 30 } });
    expect(store.get("l1")).toMatchObject({ otp: { approval: "notify", notifySeconds: 9, askTimeoutSeconds: 30 } });
    const stored = store.get("l1")!;
    store.update({ ...stored, ...(stored.kind === "login" ? { otp: undefined } : {}) } as never);
    expect(store.get("l1")).not.toHaveProperty("otp");

    store.recordUse({ route: "browser", itemId: "l1", itemName: "GitHub", requester: { kind: "main", sessionId: "picky" }, target: "fill github.com/login (password)", approval: "grant", outcome: "used" }, AT);
    expect(store.listUses({ itemId: "l1", limit: 5 })).toMatchObject([{ route: "browser", approval: "grant" }]);
    database.close();
  });

  it("reads a browser use written before its secrets were kept as it is, and keeps the secrets of a new one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const file = path.join(dir, "picky.db");
    const first = new PickyDatabase(file);
    const user = { kind: "main" as const, sessionId: "picky" };
    const store = new VaultStore(first);
    // A record as the Host wrote it before the column: the page and the secrets in one English line, and no secrets.
    store.recordUse({ route: "browser", itemId: "l1", itemName: "GitHub", requester: user, target: "fill github.com/login (password)", approval: "direct", outcome: "used" }, AT);
    first.db.exec("ALTER TABLE vault_uses DROP COLUMN secrets; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 26;");
    first.close();

    const reopened = openStore(file);
    reopened.recordUse({ route: "browser", itemId: "l1", itemName: "GitHub", requester: user, target: "github.com/login", secrets: ["password", "otp"], approval: "asked", outcome: "used" }, AT + 1);
    reopened.recordUse({ route: "browser", itemId: "l1", itemName: "GitHub", requester: user, target: "github.com/login", secrets: [], approval: "direct", outcome: "used" }, AT + 2);
    const uses = reopened.listUses({ itemId: "l1", limit: 5 });
    expect(uses.map((use) => use.secrets)).toEqual([[], ["password", "otp"], undefined]);
    expect(uses[2]).toMatchObject({ target: "fill github.com/login (password)" });
    expect(uses[2]).not.toHaveProperty("secrets");
  });

  it("skips an item whose stored settings cannot be read, keeps the rest, and logs only its id", () => {
    const database = new PickyDatabase(":memory:");
    const logged: Array<Record<string, unknown> | undefined> = [];
    const store = new VaultStore(database, (_event, fields) => { logged.push(fields); });
    const now = new Date(AT).toISOString();
    const login = { kind: "login" as const, target: { hosts: ["github.com"], username: "me" }, enabled: true, subject: "both" as const, approval: "ask" as const, notifySeconds: 5, createdAt: now, updatedAt: now };
    store.insert({ ...login, id: "good", name: "Good" });
    store.insert({ ...login, id: "bad", name: "Bad", otp: { approval: "ask", notifySeconds: 5 } });
    database.db.prepare("UPDATE vault_items SET otp = '{not json' WHERE id = 'bad'").run();

    expect(store.list().map((item) => item.id)).toEqual(["good"]);
    expect(store.get("bad")).toBeUndefined();
    expect(store.getByName("Bad")).toBeUndefined();
    expect(store.get("good")).toMatchObject({ name: "Good" });
    expect(logged).toEqual([{ itemId: "bad" }]);
    database.close();
  });
  it("list items made in the same instant by name, after the older ones", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vault-store-"));
    dirs.push(dir);
    const database = new PickyDatabase(path.join(dir, "picky.db"));
    const store = new VaultStore(database);
    const at = new Date(AT).toISOString();
    const later = new Date(AT + 1000).toISOString();
    const login = (id: string, name: string, createdAt: string) => ({
      id, name, kind: "login" as const, target: { hosts: ["example.com"], username: "me" }, enabled: false, subject: "both" as const,
      approval: "notify" as const, notifySeconds: 5, createdAt, updatedAt: createdAt,
    });
    // An import: one instant, ids in no useful order.
    store.insertAll([login("c", "site10.example.com", later), login("a", "Site2.example.com", later), login("b", "alpha.example.com", later)]);
    store.insert(login("z", "Zeta by hand", at));

    expect(store.list().map((item) => item.name)).toEqual(["Zeta by hand", "alpha.example.com", "site10.example.com", "Site2.example.com"]);
    database.close();
  });
});
