import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PickyDatabase } from "../picky-db.js";
import { SqliteGithubWatchStore } from "./watch-store.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-github-watch-"));
  file = path.join(root, "Host", "picky.db");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the watch row in picky.db", () => {
  it("starts with the switch on and nothing remembered", () => {
    const database = new PickyDatabase(file);
    expect(new SqliteGithubWatchStore(database).read()).toEqual({ enabled: true, rateLimit: { backoffStep: 0 }, consecutiveFailures: 0 });
    database.close();
  });

  it("keeps the switch, the account, the feed position, and a request-limit wait across a restart", () => {
    const first = new PickyDatabase(file);
    new SqliteGithubWatchStore(first).update({ enabled: false, login: "octocat", lastModified: "Mon, 02 Nov 2026 04:00:00 GMT", rateLimit: { backoffStep: 2, blockedUntilMs: 1_800_000_000_000, rest: { limit: 5000, remaining: 40, resetAtMs: 1_800_000_000_000 } } });
    first.close();

    const second = new PickyDatabase(file);
    const store = new SqliteGithubWatchStore(second);
    expect(store.read()).toMatchObject({ enabled: false, login: "octocat", lastModified: "Mon, 02 Nov 2026 04:00:00 GMT", rateLimit: { backoffStep: 2, blockedUntilMs: 1_800_000_000_000, rest: { remaining: 40 } } });
    store.update({ lastModified: null });
    expect(store.read().lastModified).toBeUndefined();
    expect(store.read().enabled).toBe(false);
    second.close();
  });

  it("is added to a database that was already in use, with the mailbox left as it was", async () => {
    const before = new PickyDatabase(file);
    before.db.prepare("INSERT INTO inbox_meta (key, value) VALUES ('probe', 7)").run();
    // Put the file back to what a build without the GitHub table left behind.
    before.db.exec("DROP TABLE github_watch; DROP TABLE github_followed_pr; DROP TABLE github_unlinked_pr; DROP TABLE github_own_comment; DELETE FROM schema_migrations WHERE version >= 3;");
    expect(before.version()).toBe(2);
    before.close();

    const after = new PickyDatabase(file);
    expect(after.version()).toBe(4);
    expect(new SqliteGithubWatchStore(after).read().enabled).toBe(true);
    expect(after.db.prepare("SELECT value FROM inbox_meta WHERE key = 'probe'").get()).toEqual({ value: 7 });
    after.close();
  });
});
