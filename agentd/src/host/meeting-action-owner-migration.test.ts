import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-action-owner-migration-"));
  file = path.join(root, "Host", "picky.db");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 10, 20, 9, 0, 0);

it("turns every action's kind into an unknown owner and keeps the rest of the action, its Pickle included", () => {
  const before = new PickyDatabase(file);
  new MeetingStore(before).insertMeeting({
    id: "m_a", title: "주간 회의", titleSet: true, source: "recorded", status: "ready", generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
    nextActionNumber: 4, autoRecord: false, notesUnread: false, createdAt: NOW, updatedAt: NOW,
  });
  // The table as migration 31 left it: a kind, no owner.
  before.db.exec(`
    DROP TABLE meeting_actions;
    CREATE TABLE meeting_actions (
      meeting_id TEXT NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('draft', 'pickle', 'mine')),
      status TEXT NOT NULL CHECK (status IN ('open', 'handing', 'running', 'done')),
      evidence_ms INTEGER,
      quote TEXT,
      pickle_session_id TEXT,
      reason TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (meeting_id, number)
    ) STRICT;
    DELETE FROM schema_migrations WHERE version >= 32;
  `);
  const insert = before.db.prepare("INSERT INTO meeting_actions (meeting_id, number, title, kind, status, evidence_ms, quote, pickle_session_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  insert.run("m_a", 1, "kuanyu.chen: 결과 확인 시트 연동 테스트", "mine", "open", 1_458_000, "일단 테스트 해 보겠습니다.", null, NOW);
  insert.run("m_a", 2, "가격표 메일 보내기", "draft", "running", null, null, "session-1", NOW);
  insert.run("m_a", 3, "환불 건 추리기", "pickle", "done", null, null, "session-2", NOW);
  expect(before.version()).toBe(31);
  before.close();

  const after = new PickyDatabase(file);
  expect(after.version()).toBe(34);
  const store = new MeetingStore(after);
  expect(store.actionsFor("m_a").map(({ number, title, owner, ownerName, status, evidenceMs, quote, pickleSessionId }) => ({ number, title, owner, ownerName, status, evidenceMs, quote, pickleSessionId }))).toEqual([
    { number: 1, title: "kuanyu.chen: 결과 확인 시트 연동 테스트", owner: "unknown", ownerName: undefined, status: "open", evidenceMs: 1_458_000, quote: "일단 테스트 해 보겠습니다.", pickleSessionId: undefined },
    { number: 2, title: "가격표 메일 보내기", owner: "unknown", ownerName: undefined, status: "running", evidenceMs: undefined, quote: undefined, pickleSessionId: "session-1" },
    { number: 3, title: "환불 건 추리기", owner: "unknown", ownerName: undefined, status: "done", evidenceMs: undefined, quote: undefined, pickleSessionId: "session-2" },
  ]);
  // A finished Pickle still finds its action through the rebuilt index.
  expect(store.runningActionsOfPickle("session-1").map((action) => action.number)).toEqual([2]);

  // The new columns take an owner from now on, a name only for someone else.
  store.saveAction({ meetingId: "m_a", number: 1, title: "결과 확인 시트 연동 테스트", owner: "other", ownerName: "kuanyu.chen", status: "open", updatedAt: NOW });
  store.saveAction({ meetingId: "m_a", number: 4, title: "회의록 공유", owner: "me", ownerName: "ignored", status: "open", updatedAt: NOW });
  expect(store.actionsFor("m_a").filter((action) => action.number === 1 || action.number === 4).map(({ owner, ownerName }) => ({ owner, ownerName }))).toEqual([
    { owner: "other", ownerName: "kuanyu.chen" }, { owner: "me", ownerName: undefined },
  ]);
  after.close();
});
