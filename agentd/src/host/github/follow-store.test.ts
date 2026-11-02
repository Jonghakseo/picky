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
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fullRecord(): FollowedPrRecord {
  return {
    ...newFollowedRecord({ repo: "Orbitlab/Picky", number: 812, sessionId: "s1", origin: "manual", branch: "feature", nowMs: 1_000 }),
    autoManage: true,
    responseMode: "act",
    state: "merged",
    followUntilMs: 5_000,
    lastSeenAtMs: 2_000,
    lastWakeAtMs: 3_000,
    handoffTimesMs: [2_500, 2_900],
    handedCiHead: "abc",
    sameJobName: "lint",
    sameJobFailCount: 3,
    autoManagePaused: true,
    activity: { counts: { reviews: 2, comments: 1, ciFailures: 1 }, sent: { reviews: 1, comments: 0, ciFailures: 0 }, actors: ["alice"], failingJob: "lint", ciAttempts: 3, firstAtMs: 1_500, atMs: 1_800, handling: "acting", handedAtMs: 1_900 },
    cursorAtMs: 1_800,
  };
}

describe.each([
  ["the SQLite store", () => new SqliteGithubFollowStore(new PickyDatabase(file))],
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

  it("forgets recorded comment ids after they are old enough", () => {
    const store = make();
    store.recordOwnComment("comment:1", 100);
    store.recordOwnComment("comment:2", 900);
    store.pruneOwnComments(500);
    expect(store.hasOwnComment("comment:1")).toBe(false);
    expect(store.hasOwnComment("comment:2")).toBe(true);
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
