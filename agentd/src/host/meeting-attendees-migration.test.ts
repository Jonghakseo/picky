import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { MeetingEvent } from "../domain/meeting.js";
import { MeetingStore, type MeetingRecord } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-attendees-migration-"));
  file = path.join(root, "Host", "picky.db");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 10, 5, 9, 0, 0);
const meeting = (id: string, status: MeetingRecord["status"], source: MeetingRecord["source"]): MeetingRecord => ({
  id, title: id, titleSet: true, source, status, generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
  nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: NOW, updatedAt: NOW, ...(status === "planned" ? {} : { startedAt: NOW }),
});
const event = (origin: MeetingEvent["origin"], attendees: MeetingEvent["attendees"], ref?: string): MeetingEvent => ({
  title: "CHRO", start: new Date(NOW).toISOString(), attendees, origin, ...(ref ? { ref } : {}),
});

it("gives the attendees of an event Picky made by hand to its recorded or imported meeting, and keeps Google events and planned meetings", () => {
  const before = new PickyDatabase(file);
  const store = new MeetingStore(before);
  store.insertMeeting(meeting("m_import", "ready", "imported"));
  store.setEvent("m_import", event("manual", [{ name: "나", self: true }, { name: "공필선" }]));
  store.insertMeeting(meeting("m_screen", "ready", "recorded"));
  store.setEvent("m_screen", event("screen", []));
  store.insertMeeting(meeting("m_google", "ready", "recorded"));
  store.setEvent("m_google", event("google", [{ name: "김지원" }], "google:a"));
  store.insertMeeting(meeting("m_planned", "planned", "planned"));
  store.setEvent("m_planned", event("manual", [{ name: "박민지" }]));
  // The file as migration 17 left it.
  before.db.exec("ALTER TABLE meetings DROP COLUMN attendees; ALTER TABLE github_followed_pr DROP COLUMN passed_ci_head; ALTER TABLE meetings DROP COLUMN speaker_count; ALTER TABLE github_followed_pr DROP COLUMN conflicted_head; ALTER TABLE meeting_settings DROP COLUMN briefing_instructions; ALTER TABLE meetings DROP COLUMN location; DELETE FROM schema_migrations WHERE version >= 18;");
  expect(before.version()).toBe(17);
  before.close();

  const after = new PickyDatabase(file);
  expect(after.version()).toBe(34);
  const migrated = new MeetingStore(after);
  expect(migrated.getEvent("m_import")).toBeUndefined();
  expect(migrated.getMeeting("m_import")?.attendees).toEqual([{ name: "나", self: true }, { name: "공필선" }]);
  // An empty list stays unset: the meeting follows the next event it is linked to.
  expect(migrated.getEvent("m_screen")).toBeUndefined();
  expect(migrated.getMeeting("m_screen")?.attendees).toBeUndefined();
  expect(migrated.getEvent("m_google")).toMatchObject({ ref: "google:a", attendees: [{ name: "김지원" }] });
  expect(migrated.getMeeting("m_google")?.attendees).toBeUndefined();
  expect(migrated.getEvent("m_planned")).toMatchObject({ origin: "manual", attendees: [{ name: "박민지" }] });
  after.close();
});
