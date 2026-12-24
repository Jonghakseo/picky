/** The follow's tables in the Host's `picky.db`: what is saved comes back the same after the file is opened again. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PickyDatabase } from "../picky-db.js";
import { MemoryGithubFollowStore, newFollowedRecord, SqliteGithubFollowStore, type FollowedPrRecord, type GithubFollowStore } from "./follow-store.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "picky-follow-store-"));
  file = path.join(dir, "picky.db");
});
const opened: PickyDatabase[] = [];
afterEach(() => {
  // Windows does not delete an open file.
  for (const database of opened.splice(0)) database.close();
  rmSync(dir, { recursive: true, force: true });
});

function openDatabase(): PickyDatabase {
  const database = new PickyDatabase(file);
  opened.push(database);
  return database;
}

function fullRecord(): FollowedPrRecord {
  return {
    ...newFollowedRecord({ repo: "Orbitlab/Picky", number: 812, sessionId: "s1", origin: "manual", branch: "feature", nowMs: 1_000 }),
    autoManage: true,
    responseStyleId: "act",
    note: "Run the e2e tests too.",
    state: "merged",
    followUntilMs: 5_000,
    lastSeenAtMs: 2_000,
    lastWakeAtMs: 3_000,
    handoffTimesMs: [2_500, 2_900],
    handedCiHead: "abc",
    passedCiHead: "def",
    sameJobName: "lint",
    sameJobFailCount: 3,
    autoManagePaused: true,
    activity: { counts: { reviews: 2, comments: 1, ciFailures: 1, approvals: 0, ciPasses: 0, conflicts: 0 }, sent: { reviews: 1, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 }, actors: ["alice"], failingJob: "lint", ciAttempts: 3, firstAtMs: 1_500, atMs: 1_800, handling: "acting", handedAtMs: 1_900 },
    lastTitle: "Fix the dock",
    lastUrl: "https://github.com/Orbitlab/Picky/pull/812",
    cursorAtMs: 1_800,
  };
}

describe.each([
  ["the SQLite store", () => new SqliteGithubFollowStore(openDatabase())],
  ["the in-memory store", () => new MemoryGithubFollowStore()],
])("%s", (_name, make: () => GithubFollowStore) => {
  it("keeps a followed PR with everything the guards need, and finds it by repository without case", () => {
    const store = make();
    store.saveFollowed(fullRecord());
    expect(store.getFollowed({ repo: "orbitlab/picky", number: 812 })).toEqual(fullRecord());
    store.saveFollowed({ ...fullRecord(), autoManage: false });
    expect(store.listFollowed()).toHaveLength(1);
    store.removeFollowed({ repo: "ORBITLAB/PICKY", number: 812 });
    expect(store.listFollowed()).toEqual([]);
  });

  it("keeps the response styles in the order they were made, an edited built-in beside them, and the default and the language", () => {
    const store = make();
    expect(store.listStyles()).toEqual([]);
    expect(store.readStyleSettings()).toEqual({ defaultStyleId: "ask" });
    store.saveStyle({ id: "style-1", name: "First", instruction: "One." });
    store.saveStyle({ id: "act", builtIn: "act", instruction: "Only lint." });
    store.saveStyle({ id: "style-2", name: "Second", instruction: "Two." });
    // Saving again changes the text and leaves the place alone.
    store.saveStyle({ id: "style-1", name: "First (v2)", instruction: "One again." });
    expect(store.listStyles()).toEqual([
      { id: "style-1", name: "First (v2)", instruction: "One again." },
      { id: "act", builtIn: "act", instruction: "Only lint." },
      { id: "style-2", name: "Second", instruction: "Two." },
    ]);
    store.removeStyle("act");
    expect(store.listStyles().map((style) => style.id)).toEqual(["style-1", "style-2"]);
    store.writeStyleSettings({ defaultStyleId: "style-2" });
    store.writeStyleSettings({ language: "ko" });
    expect(store.readStyleSettings()).toEqual({ defaultStyleId: "style-2", language: "ko" });
  });

  it("remembers what a session unlinked, per session, until it is relinked", () => {
    const store = make();
    store.addUnlinked({ sessionId: "s1", repo: "o/r", number: 1, unlinkedAtMs: 10, title: "T" });
    store.addUnlinked({ sessionId: "s2", repo: "o/r", number: 1, unlinkedAtMs: 11 });
    expect(store.isUnlinked("s1", { repo: "O/R", number: 1 })).toBe(true);
    expect(store.isUnlinked("s1", { repo: "o/r", number: 2 })).toBe(false);
    expect(store.listUnlinked("s1")).toEqual([{ sessionId: "s1", repo: "o/r", number: 1, unlinkedAtMs: 10, title: "T" }]);
    store.removeUnlinked("s1", { repo: "o/r", number: 1 });
    expect(store.listUnlinked().map((entry) => entry.sessionId)).toEqual(["s2"]);
  });
});

it("is still there when the database is opened again", () => {
  const first = new PickyDatabase(file);
  new SqliteGithubFollowStore(first).saveFollowed(fullRecord());
  first.close();
  const second = new PickyDatabase(file);
  expect(new SqliteGithubFollowStore(second).listFollowed()).toEqual([fullRecord()]);
  second.close();
});

it("keeps the styles, the default, and the language when the database is opened again", () => {
  const first = new PickyDatabase(file);
  const store = new SqliteGithubFollowStore(first);
  store.saveStyle({ id: "style-1", name: "First", instruction: "One." });
  store.writeStyleSettings({ defaultStyleId: "style-1", language: "en" });
  first.close();
  const second = new PickyDatabase(file);
  const reopened = new SqliteGithubFollowStore(second);
  expect(reopened.listStyles()).toEqual([{ id: "style-1", name: "First", instruction: "One." }]);
  expect(reopened.readStyleSettings()).toEqual({ defaultStyleId: "style-1", language: "en" });
  second.close();
});

it("turns the response mode of a PR followed before the styles into the built-in style with that id", () => {
  const before = new PickyDatabase(file);
  const record = (number: number, mode: string): void => {
    before.db
      .prepare("INSERT INTO github_followed_pr (repo, number, session_id, origin, response_mode, cursor_at, followed_at) VALUES ('orbitlab/picky', ?, 's1', 'auto', ?, 1, 1)")
      .run(number, mode);
  };
  record(1, "ask");
  record(2, "act");
  // The file as a build before the styles left it: no style columns, no style tables (and no inbox topics).
  before.db.exec("DROP INDEX inbox_items_topic; ALTER TABLE inbox_items DROP COLUMN first_delivered_at; CREATE UNIQUE INDEX inbox_items_dedupe ON inbox_items (source_key, dedupe_key) WHERE dedupe_key IS NOT NULL; DROP TABLE github_response_style; DROP TABLE github_style_settings; ALTER TABLE github_followed_pr DROP COLUMN response_style_id; ALTER TABLE github_followed_pr DROP COLUMN note; ALTER TABLE meeting_settings DROP COLUMN calendar_sync; ALTER TABLE meeting_settings DROP COLUMN briefings; ALTER TABLE meeting_settings DROP COLUMN briefing_lead_minutes; ALTER TABLE meeting_settings DROP COLUMN detect_calls; ALTER TABLE meeting_settings DROP COLUMN live_candidates; ALTER TABLE meeting_events DROP COLUMN user_edited; ALTER TABLE meeting_events DROP COLUMN description; ALTER TABLE meeting_events DROP COLUMN location; ALTER TABLE meeting_events DROP COLUMN conference_url; ALTER TABLE meetings DROP COLUMN live_candidates; ALTER TABLE meetings DROP COLUMN context; ALTER TABLE meetings DROP COLUMN notes_unread; ALTER TABLE meetings DROP COLUMN memo; ALTER TABLE transcript_segments DROP COLUMN voice; ALTER TABLE transcript_runs DROP COLUMN voice_names; ALTER TABLE meetings DROP COLUMN attendees; DROP TABLE meeting_dismissed_events; ALTER TABLE inbox_items DROP COLUMN source_meeting_id; ALTER TABLE github_followed_pr DROP COLUMN passed_ci_head; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE github_followed_pr DROP COLUMN conflicted_head; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 7;");
  expect(before.version()).toBe(6);
  before.close();

  const after = new PickyDatabase(file);
  const store = new SqliteGithubFollowStore(after);
  expect(store.getFollowed({ repo: "orbitlab/picky", number: 1 })).toMatchObject({ responseStyleId: "ask" });
  expect(store.getFollowed({ repo: "orbitlab/picky", number: 2 })).toMatchObject({ responseStyleId: "act" });
  expect(store.getFollowed({ repo: "orbitlab/picky", number: 2 })?.note).toBeUndefined();
  expect(store.readStyleSettings()).toEqual({ defaultStyleId: "ask" });
  after.close();
});
