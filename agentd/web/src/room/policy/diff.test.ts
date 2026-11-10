import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changeCounts, defaultCommitHash, diffLineKind, diffStatusLetter, parseCommitsResult, parseDiffResult } from "./diff";

interface RecordedDiff {
  name: string;
  document: Record<string, unknown> & { files?: Array<Record<string, unknown>> };
}

// Every `diff` answer the Host's scenarios pin (the answers the Mac's review window reads): the phone shows the same files.
const scenarios = new URL("../../../../../contracts/repository/scenarios/", import.meta.url);
const recorded: RecordedDiff[] = readdirSync(scenarios)
  .filter((name) => name.endsWith(".json"))
  .flatMap((name) => {
    const scenario = JSON.parse(readFileSync(new URL(name, scenarios), "utf8")) as { steps: Array<{ query?: { kind: string }; expect?: RecordedDiff["document"] }> };
    return scenario.steps.flatMap((step, index) => (step.query?.kind === "diff" && step.expect ? [{ name: `${name} step ${index}`, document: step.expect }] : []));
  });

describe("parseDiffResult over the Host's recorded answers", () => {
  it("covers the answers the phone has to read", () => {
    expect(recorded.length).toBeGreaterThan(30);
    const files = recorded.flatMap(({ document }) => document.files ?? []);
    expect(files.some((file) => file.isBinary === true)).toBe(true);
    expect(files.some((file) => file.isUnreadable === true)).toBe(true);
    expect(files.some((file) => file.isTruncated === true)).toBe(true);
    expect(files.some((file) => file.status === "renamed")).toBe(true);
    expect(recorded.some(({ document }) => document.filesTruncated === true)).toBe(true);
  });

  it("keeps each file's path, status, counts, flags, and hunks as the Host sent them", () => {
    for (const { name, document } of recorded) {
      if (document.error) continue;
      const parsed = parseDiffResult(document);
      expect(parsed.kind, name).toBe("files");
      if (parsed.kind !== "files") continue;
      expect(parsed.filesTruncated, name).toBe(document.filesTruncated === true);
      expect(parsed.files, name).toHaveLength(document.files?.length ?? 0);
      parsed.files.forEach((file, index) => {
        const sent = document.files?.[index] ?? {};
        expect(file, `${name} ${file.path}`).toMatchObject({
          path: sent.path,
          status: sent.status,
          additions: sent.additions,
          deletions: sent.deletions,
          isBinary: sent.isBinary,
          isUnreadable: sent.isUnreadable,
          isTruncated: sent.isTruncated,
        });
        // A very long hunk is recorded as `{ count, sha256 }` instead of its lines: only its header can be compared.
        const sentHunks = sent.hunks as Array<{ header: string; lines: string[] | { count: number } }>;
        expect(file.hunks.map((hunk) => hunk.header), `${name} ${file.path}`).toEqual(sentHunks.map((hunk) => hunk.header));
        file.hunks.forEach((hunk, hunkIndex) => {
          const lines = sentHunks[hunkIndex]?.lines;
          if (Array.isArray(lines)) expect(hunk.lines, `${name} ${file.path}`).toEqual(lines);
        });
        expect(file.previousPath, `${name} ${file.path}`).toBe(sent.previousPath);
      });
    }
  });

  it("maps each recorded error document to a state the tab already has", () => {
    const expected: Record<string, string> = {
      notGitRepository: "notGitRepository",
      folderMissing: "notGitRepository",
      noBranchBase: "noBranchBase",
      resultTooLarge: "tooLarge",
      gitFailed: "failed",
    };
    const errors = recorded.filter(({ document }) => document.error);
    expect(errors.length).toBeGreaterThan(3);
    for (const { name, document } of errors) {
      const code = (document.error as { code: string }).code;
      expect(parseDiffResult(document).kind, name).toBe(expected[code]);
    }
  });
});

describe("parseDiffResult", () => {
  it("reads a document it cannot use, such as the old daemon's, as a failed question and never throws", () => {
    for (const data of [undefined, null, "diff", { isGitRepo: true, files: [{ path: "a.ts", diff: "@@\n+a\n" }] }, { kind: "diff" }, { kind: "diff", error: {} }]) {
      expect(parseDiffResult(data).kind).toBe("failed");
    }
  });

  it("drops a file without a path and a hunk without a header", () => {
    const parsed = parseDiffResult({
      kind: "diff",
      files: [{ status: "modified", hunks: [] }, { path: "a.ts", status: "modified", hunks: [{ lines: ["+x"] }, { header: "@@ -1 +1 @@", lines: ["-a", "+b"] }] }],
    });
    expect(parsed).toMatchObject({ kind: "files", files: [{ path: "a.ts", hunks: [{ header: "@@ -1 +1 @@", lines: ["-a", "+b"] }] }] });
    expect(parsed.kind === "files" && parsed.files).toHaveLength(1);
  });
});

describe("diff lines", () => {
  it("reads a line by its marker, so a removed line that starts with dashes is still a removal", () => {
    expect(diffLineKind("+added")).toBe("add");
    expect(diffLineKind("-removed")).toBe("remove");
    expect(diffLineKind("--- comment")).toBe("remove");
    expect(diffLineKind("+++ not a header")).toBe("add");
    expect(diffLineKind(" unchanged")).toBe("context");
    expect(diffLineKind("")).toBe("context");
    expect(changeCounts(4, 1)).toBe("+4 -1");
  });

  it("shows the Mac's status letters", () => {
    expect(["added", "modified", "deleted", "renamed"].map((status) => diffStatusLetter(status as never))).toEqual(["A", "M", "D", "R"]);
  });
});

describe("the commit list", () => {
  const sent = (hash: string, fields: Record<string, unknown> = {}) => ({
    hash, shortHash: hash.slice(0, 7), subject: "fix", author: "Jong", date: 1_700_000_000, isInBase: false, filesChanged: 2, additions: 5, deletions: 1, ...fields,
  });
  const A = "a".repeat(40);
  const B = "b".repeat(40);

  it("reads each row as the Host sent it, with the date in milliseconds", () => {
    const parsed = parseCommitsResult({ kind: "commits", commits: [sent(A), sent(B, { isInBase: true, subject: "older" })] });
    expect(parsed).toEqual({
      kind: "commits",
      commits: [
        { hash: A, shortHash: "aaaaaaa", subject: "fix", author: "Jong", date: 1_700_000_000_000, isInBase: false, filesChanged: 2, additions: 5, deletions: 1 },
        { hash: B, shortHash: "bbbbbbb", subject: "older", author: "Jong", date: 1_700_000_000_000, isInBase: true, filesChanged: 2, additions: 5, deletions: 1 },
      ],
    });
  });

  it("drops a row that has no usable hash, because nothing could be asked about it", () => {
    const parsed = parseCommitsResult({ kind: "commits", commits: [sent("not-a-hash"), { subject: "no hash" }, sent(A)] });
    expect(parsed.kind === "commits" && parsed.commits.map((commit) => commit.hash)).toEqual([A]);
  });

  it("reads a folder that is not a repository, and every other failure, as the panel words them", () => {
    expect(parseCommitsResult({ kind: "commits", error: { code: "notGitRepository" } })).toEqual({ kind: "notGitRepository" });
    expect(parseCommitsResult({ kind: "commits", error: { code: "folderMissing" } })).toEqual({ kind: "notGitRepository" });
    expect(parseCommitsResult({ kind: "commits", error: { code: "gitFailed" } })).toEqual({ kind: "failed" });
    expect(parseCommitsResult(null)).toEqual({ kind: "failed" });
    expect(parseCommitsResult({ kind: "diff", files: [] })).toEqual({ kind: "failed" });
  });

  it("opens on the newest commit that is new on the branch, else the newest", () => {
    const commits = (rows: Array<[string, boolean]>) => {
      const parsed = parseCommitsResult({ kind: "commits", commits: rows.map(([hash, isInBase]) => sent(hash, { isInBase })) });
      return parsed.kind === "commits" ? parsed.commits : [];
    };
    expect(defaultCommitHash(commits([[A, true], [B, false]]))).toBe(B);
    expect(defaultCommitHash(commits([[A, true], [B, true]]))).toBe(A);
    expect(defaultCommitHash([])).toBeUndefined();
  });
});
