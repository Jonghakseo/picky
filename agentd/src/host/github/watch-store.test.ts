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
    // Put the file back to what a build without the GitHub table (and without inbox topics) left behind.
    before.db.exec("DROP INDEX inbox_items_topic; ALTER TABLE inbox_items DROP COLUMN first_delivered_at; CREATE UNIQUE INDEX inbox_items_dedupe ON inbox_items (source_key, dedupe_key) WHERE dedupe_key IS NOT NULL; DROP TABLE github_watch; DROP TABLE github_followed_pr; DROP TABLE github_unlinked_pr; DROP TABLE github_response_style; DROP TABLE github_style_settings; ALTER TABLE meeting_settings DROP COLUMN calendar_sync; ALTER TABLE meeting_settings DROP COLUMN briefings; ALTER TABLE meeting_settings DROP COLUMN briefing_lead_minutes; ALTER TABLE meeting_settings DROP COLUMN detect_calls; ALTER TABLE meeting_settings DROP COLUMN live_candidates; ALTER TABLE meeting_events DROP COLUMN user_edited; ALTER TABLE meeting_events DROP COLUMN description; ALTER TABLE meeting_events DROP COLUMN location; ALTER TABLE meeting_events DROP COLUMN conference_url; ALTER TABLE meetings DROP COLUMN live_candidates; ALTER TABLE meetings DROP COLUMN context; ALTER TABLE meetings DROP COLUMN notes_unread; ALTER TABLE meetings DROP COLUMN memo; ALTER TABLE transcript_segments DROP COLUMN voice; ALTER TABLE transcript_runs DROP COLUMN voice_names; ALTER TABLE meetings DROP COLUMN attendees; DROP TABLE meeting_dismissed_events; ALTER TABLE inbox_items DROP COLUMN source_meeting_id; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 3;");
    expect(before.version()).toBe(2);
    before.close();

    const after = new PickyDatabase(file);
    expect(after.version()).toBe(32);
    expect(new SqliteGithubWatchStore(after).read().enabled).toBe(true);
    expect(after.db.prepare("SELECT value FROM inbox_meta WHERE key = 'probe'").get()).toEqual({ value: 7 });
    after.close();
  });

  it("drops the comment-id table that version 4 made on a machine that already ran it", () => {
    const before = new PickyDatabase(file);
    // What a build that stopped at version 4 left behind (before inbox topics): the table exists, with a row in it.
    before.db.exec("DROP INDEX inbox_items_topic; ALTER TABLE inbox_items DROP COLUMN first_delivered_at; CREATE UNIQUE INDEX inbox_items_dedupe ON inbox_items (source_key, dedupe_key) WHERE dedupe_key IS NOT NULL; CREATE TABLE github_own_comment (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL) STRICT; INSERT INTO github_own_comment VALUES ('comment:1', 1); DROP TABLE github_response_style; DROP TABLE github_style_settings; ALTER TABLE github_followed_pr DROP COLUMN response_style_id; ALTER TABLE github_followed_pr DROP COLUMN note; ALTER TABLE github_followed_pr DROP COLUMN last_title; ALTER TABLE github_followed_pr DROP COLUMN last_url; ALTER TABLE meeting_settings DROP COLUMN calendar_sync; ALTER TABLE meeting_settings DROP COLUMN briefings; ALTER TABLE meeting_settings DROP COLUMN briefing_lead_minutes; ALTER TABLE meeting_settings DROP COLUMN detect_calls; ALTER TABLE meeting_settings DROP COLUMN live_candidates; ALTER TABLE meeting_events DROP COLUMN user_edited; ALTER TABLE meeting_events DROP COLUMN description; ALTER TABLE meeting_events DROP COLUMN location; ALTER TABLE meeting_events DROP COLUMN conference_url; ALTER TABLE meetings DROP COLUMN live_candidates; ALTER TABLE meetings DROP COLUMN context; ALTER TABLE meetings DROP COLUMN notes_unread; ALTER TABLE meetings DROP COLUMN memo; ALTER TABLE transcript_segments DROP COLUMN voice; ALTER TABLE transcript_runs DROP COLUMN voice_names; ALTER TABLE meetings DROP COLUMN attendees; DROP TABLE meeting_dismissed_events; ALTER TABLE inbox_items DROP COLUMN source_meeting_id; ALTER TABLE github_followed_pr DROP COLUMN passed_ci_head; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE github_followed_pr DROP COLUMN conflicted_head; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 5;");
    before.close();

    const after = new PickyDatabase(file);
    expect(after.version()).toBe(32);
    expect(after.db.prepare("SELECT name FROM sqlite_master WHERE name = 'github_own_comment'").get()).toBeUndefined();
    after.close();
  });
});
