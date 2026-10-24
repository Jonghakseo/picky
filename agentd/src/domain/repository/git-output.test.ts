import { describe, expect, it } from "vitest";
import {
  isObjectHash,
  parseAheadBehind,
  parseBranchRecords,
  parseCommitLog,
  parseHashLines,
  parseNullSeparatedPaths,
  parseNumstatTotals,
  parseNumstatWithFiles,
} from "./git-output.js";

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);
const HASH_C = "c".repeat(64);

describe("parseNumstatTotals", () => {
  it("adds the rows and skips a binary row", () => {
    expect(parseNumstatTotals("2\t1\tSources/App.swift\n-\t-\tAssets/logo.png\n3\t0\tREADME.md\n")).toEqual({
      insertions: 5,
      deletions: 1,
    });
  });

  it("returns zero for empty output and ignores rows without two fields", () => {
    expect(parseNumstatTotals("")).toEqual({ insertions: 0, deletions: 0 });
    expect(parseNumstatTotals("7\nnot numbers\there\n")).toEqual({ insertions: 0, deletions: 0 });
  });
});

describe("parseNumstatWithFiles", () => {
  it("counts a binary row as a changed file with no lines", () => {
    expect(parseNumstatWithFiles("2\t1\ta.swift\n-\t-\tlogo.png\n3\t0\tdir\twith tab.md\n")).toEqual({
      files: 3,
      additions: 5,
      deletions: 1,
    });
  });

  it("skips rows that do not have three fields", () => {
    expect(parseNumstatWithFiles("2\t1\n\nfoo\n")).toEqual({ files: 0, additions: 0, deletions: 0 });
  });
});

describe("parseAheadBehind", () => {
  it("reads behind first, then ahead", () => {
    expect(parseAheadBehind("4\t2\n")).toEqual({ ahead: 2, behind: 4 });
    expect(parseAheadBehind("0 7")).toEqual({ ahead: 7, behind: 0 });
  });

  it("returns zeros for output it cannot read", () => {
    expect(parseAheadBehind("")).toEqual({ ahead: 0, behind: 0 });
    expect(parseAheadBehind("3")).toEqual({ ahead: 0, behind: 0 });
    expect(parseAheadBehind("x\ty")).toEqual({ ahead: 0, behind: 0 });
  });
});

describe("path and hash lists", () => {
  it("splits NUL-separated paths and drops empty pieces", () => {
    expect(parseNullSeparatedPaths("a.txt\0dir/b c.txt\0\0")).toEqual(["a.txt", "dir/b c.txt"]);
    expect(parseNullSeparatedPaths("")).toEqual([]);
  });

  it("reads one hash per line", () => {
    expect(parseHashLines(`${HASH_A}\n${HASH_B}\n`)).toEqual([HASH_A, HASH_B]);
  });

  it("accepts sha-1 and sha-256 hashes only", () => {
    expect(isObjectHash(HASH_A)).toBe(true);
    expect(isObjectHash(HASH_C)).toBe(true);
    expect(isObjectHash("abc123")).toBe(false);
    expect(isObjectHash("g".repeat(40))).toBe(false);
    expect(isObjectHash("a".repeat(41))).toBe(false);
  });
});

describe("parseCommitLog", () => {
  const record = (hash: string, subject: string, numstat: string[]): string =>
    `\0${hash}\u001f${hash.slice(0, 7)}\u001fAda Lovelace\u001f1700000000\u001f${subject}\n\n${numstat.join("\n")}\n`;

  it("reads headers and numstat totals in git's order", () => {
    const raw = record(HASH_A, "second | pipe\u001fkept", ["2\t1\ta.txt", "-\t-\tlogo.png"]) + record(HASH_B, "first", ["5\t0\tb.txt"]);

    expect(parseCommitLog(raw)).toEqual([
      {
        hash: HASH_A,
        shortHash: "aaaaaaa",
        subject: "second | pipe\u001fkept",
        author: "Ada Lovelace",
        date: 1700000000,
        isInBase: false,
        filesChanged: 2,
        additions: 2,
        deletions: 1,
      },
      {
        hash: HASH_B,
        shortHash: "bbbbbbb",
        subject: "first",
        author: "Ada Lovelace",
        date: 1700000000,
        isInBase: false,
        filesChanged: 1,
        additions: 5,
        deletions: 0,
      },
    ]);
  });

  it("keeps the changed-file counts of a commit whose subject ends in a CR", () => {
    // Swift split the log by Character, where "\r\n" is one character and not a separator, so that commit lost its
    // counts. Here only "\n" separates lines (contracts/repository/README.md, "Intended differences from Swift").
    const raw = record(HASH_A, "ends in a carriage return\r", ["2\t1\ta.txt", "4\t0\tb.txt"]);

    expect(parseCommitLog(raw)).toEqual([expect.objectContaining({ filesChanged: 2, additions: 6, deletions: 1 })]);
  });

  it("marks commits the base already has", () => {
    const raw = record(HASH_A, "new work", []) + record(HASH_B, "history", []);

    expect(parseCommitLog(raw, new Set([HASH_A])).map((commit) => commit.isInBase)).toEqual([false, true]);
  });

  it("drops a record without a hash or with too few fields, and reads a commit with no changes", () => {
    const raw = `\0not-a-hash\u001fx\u001fy\u001f1\u001fz\n\0${HASH_A}\u001fonly\u001ffour\u001ffields\n${record(HASH_B, "empty", [])}`;

    const commits = parseCommitLog(raw);

    expect(commits.map((commit) => commit.hash)).toEqual([HASH_B]);
    expect(commits[0]).toMatchObject({ filesChanged: 0, additions: 0, deletions: 0 });
  });
});

describe("parseBranchRecords", () => {
  it("reads branches with and without a worktree", () => {
    const raw = [
      `main\u001f${HASH_A}\u001f1700000100\u001f/repo`,
      `feature/x\u001f${HASH_B}\u001f1700000000\u001f`,
      `old\u001f${HASH_B}\u001f1600000000`,
      "",
    ].join("\n");

    expect(parseBranchRecords(raw)).toEqual([
      { name: "main", tipCommit: HASH_A, committerDate: 1700000100, worktreePath: "/repo" },
      { name: "feature/x", tipCommit: HASH_B, committerDate: 1700000000 },
      { name: "old", tipCommit: HASH_B, committerDate: 1600000000 },
    ]);
  });

  it("skips lines without a name or with too few fields", () => {
    expect(parseBranchRecords(`\u001f${HASH_A}\u001f1\u001f\nlonely\u001fone\n`)).toEqual([]);
  });
});
