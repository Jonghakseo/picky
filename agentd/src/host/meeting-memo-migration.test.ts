import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-memo-migration-"));
  file = path.join(root, "Host", "picky.db");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 10, 5, 9, 0, 0);

it("folds a file's memo rows into one memo text per meeting, oldest first, with their times", () => {
  const before = new PickyDatabase(file);
  const store = new MeetingStore(before);
  for (const id of ["m_a", "m_b", "m_c"]) {
    store.insertMeeting({
      id, title: id, titleSet: true, source: "recorded", status: "ready", generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
      nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: NOW, updatedAt: NOW,
    });
  }
  // The file as migration 14 left it: the memo rows, no memo column. Rows are inserted out of order to show the order is by time.
  before.db.exec("ALTER TABLE meetings DROP COLUMN memo; ALTER TABLE transcript_segments DROP COLUMN voice; ALTER TABLE transcript_runs DROP COLUMN voice_names; ALTER TABLE meetings DROP COLUMN attendees; ALTER TABLE github_followed_pr DROP COLUMN passed_ci_head; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE github_followed_pr DROP COLUMN conflicted_head; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 15;");
  before.db.exec("CREATE TABLE meeting_memos (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, text TEXT NOT NULL, at_ms INTEGER, created_at INTEGER NOT NULL) STRICT;");
  const insert = before.db.prepare("INSERT INTO meeting_memos (id, meeting_id, text, at_ms, created_at) VALUES (?, ?, ?, ?, ?)");
  insert.run("x3", "m_a", "회의 끝나고 떠오른 것", null, NOW + 3_000);
  insert.run("x1", "m_a", "마야가 예산 결정권자", 125_000, NOW + 1_000);
  insert.run("x2", "m_a", "두 줄\n짜리  메모", 3_725_000, NOW + 2_000);
  insert.run("y1", "m_b", "다른 회의 메모", 5_000, NOW);
  expect(before.version()).toBe(14);
  before.close();

  const after = new PickyDatabase(file);
  expect(after.version()).toBe(32);
  const migrated = new MeetingStore(after);
  expect(migrated.getMeeting("m_a")?.memo).toBe("- 02:05 마야가 예산 결정권자\n- 62:05 두 줄 짜리  메모\n- 회의 끝나고 떠오른 것");
  expect(migrated.getMeeting("m_b")?.memo).toBe("- 00:05 다른 회의 메모");
  expect(migrated.getMeeting("m_c")?.memo).toBeUndefined();
  expect(after.db.prepare("SELECT name FROM sqlite_master WHERE name = 'meeting_memos'").get()).toBeUndefined();
  after.close();
});
