import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { contentFromDocument, diffFromDocument, fileDiffFromDocument, isDocument, loadFailure, wireRevision } from "./documents";
import { fileDiff, fileFingerprint, hostHunk, hunkRanges, reviewDiff, sameDiff } from "./diff";
import { revealContext } from "./context";
import { buildDiffRows } from "./rows";
import { diffNumbering, scopeRevision, type ReviewScope } from "./types";

const SCENARIOS = new URL("../../../../../contracts/repository/scenarios/", import.meta.url);

interface Recorded {
  scenario: string;
  scope: ReviewScope;
  document: Parameters<typeof diffFromDocument>[0];
}

/** Every recorded diff whose lines were stored (a digest pins only their hash). A query with `limits` is the phone's, not the window's. */
const recorded: Recorded[] = readdirSync(SCENARIOS).flatMap((name) =>
  JSON.parse(readFileSync(new URL(name, SCENARIOS), "utf8")).steps
    .filter((step: any) => step.query?.kind === "diff" && step.expect.files && !step.digest && !step.query.limits)
    .map((step: any) => ({ scenario: name, scope: step.query.scope, document: step.expect })));

describe("the Host's recorded diffs", () => {
  it("has recorded answers to replay", () => {
    expect(existsSync(SCENARIOS)).toBe(true);
    expect(recorded.length).toBeGreaterThan(25);
  });

  // parity: P06-013, P06-014, P06-015
  it.each(recorded)("$scenario $scope.kind keeps every line, mode and name of the document", ({ scope, document }) => {
    const diff = diffFromDocument(document, scope);
    const written = diff.files.map((file) => ({
      ...file,
      hunks: file.hunks.map(({ header, lines }) => ({
        header,
        lines: lines.map((line) => ({ addition: "+", deletion: "-", context: " " })[line.kind] + line.text),
      })),
    }));
    const byPath = <T extends { path: string }>(files: readonly T[]): T[] => [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
    expect(byPath(written)).toEqual(byPath(document.files.map((file) => ({ ...file, hunks: file.hunks.map(({ header, lines }) => ({ header, lines })) }))));
    expect(new Set(diff.files.map((file) => file.path)).size).toBe(diff.files.length);
  });

  // parity: P06-014
  it.each(recorded)("$scenario $scope.kind numbers lines as its headers say and draws each line once", ({ scope, document }) => {
    const { files } = diffFromDocument(document, scope);
    for (const hunk of files.flatMap((file) => file.hunks)) {
      const ranges = hunkRanges(hunk.header);
      const old = hunk.lines.filter((line) => line.kind !== "addition").map((line) => line.oldNumber);
      const fresh = hunk.lines.filter((line) => line.kind !== "deletion").map((line) => line.newNumber);
      expect([old.length, fresh.length]).toEqual([ranges.oldCount, ranges.newCount]);
      if (old.length > 0) expect([old[0], old.at(-1)]).toEqual([ranges.oldStart, ranges.oldStart + ranges.oldCount - 1]);
      if (fresh.length > 0) expect([fresh[0], fresh.at(-1)]).toEqual([ranges.newStart, ranges.newStart + ranges.newCount - 1]);
    }
    for (const layout of ["unified", "split"] as const) {
      const rows = buildDiffRows({ files, numbering: diffNumbering(diffFromDocument(document, scope)), layout, collapsedPaths: new Set(), comments: [] });
      rows.forEach((segment, index) => {
        const drawn = segment.rows.flatMap((row) => (row.type === "line" ? [`${row.hunk}:${row.line}`] : row.type === "split" ? [...new Set([row.left, row.right])].filter((line) => line !== undefined).map((line) => `${row.hunk}:${line}`) : []));
        const all = files[index]!.hunks.flatMap((hunk, at) => hunk.lines.map((_, line) => `${at}:${line}`));
        expect(files[index]!.isBinary ? [] : [...drawn].sort()).toEqual(files[index]!.isBinary ? [] : [...all].sort());
      });
    }
  });

  it("reads the recorded file answers in every state", () => {
    const answers = JSON.parse(readFileSync(new URL("file-reads.json", SCENARIOS), "utf8")).steps.filter((step: any) => step.query?.kind === "file" && step.expect.state).map((step: any) => step.expect);
    const states = new Set(answers.map((answer: any) => contentFromDocument(answer).state));
    expect(states).toEqual(new Set(["text", "binary", "missing", "unreadable"]));
  });

  // parity: P06-013
  it("joins a type change into one hunk list, the old object first", () => {
    const typeChange = recorded.find(({ scenario }) => scenario === "type-change-symlink.json")!;
    const file = diffFromDocument(typeChange.document, typeChange.scope).files.find(({ hunks }) => hunks.length === 2)!;
    expect(file.status).toBe("modified");
    expect(file.hunks[0]!.lines.every((line) => line.kind === "deletion")).toBe(true);
    expect(file.hunks[1]!.lines.every((line) => line.kind === "addition")).toBe(true);
    // Nothing lies between the two, so the viewer draws them as one hunk.
    expect(revealContext(file, undefined, new Set()).file.hunks).toHaveLength(1);
  });
});

describe("an answer of the Host", () => {
  const steps: { query?: { kind: string }; digest?: unknown; expect: any }[] = readdirSync(SCENARIOS).flatMap((name) => JSON.parse(readFileSync(new URL(name, SCENARIOS), "utf8")).steps);
  const KINDS = ["probe", "diff", "commits", "commitHashes", "branches", "workingTreeSummary", "files", "file"];

  // parity: P06-023
  it("is read as a document in every form the Host was recorded with", () => {
    const answers = steps.filter(({ query, expect: document, digest }) => query && KINDS.includes(query.kind) && !digest && !document.error);
    for (const { query, expect: document } of answers) expect(isDocument(query!.kind, document), `${query!.kind} ${JSON.stringify(document).slice(0, 200)}`).toBe(true);
    expect([...new Set(answers.map(({ query }) => query!.kind))].sort()).toEqual([...KINDS].sort());
  });

  // parity: P06-023
  it("is none without a field, with a field of another kind, or with a status nobody knows", () => {
    const file = { path: "a", status: "added", isBinary: false, isTruncated: false, isUnreadable: false, hunks: [{ header: "@@", oldStart: 0, newStart: 1, lines: ["+x"] }] };
    const diff = (more: object) => isDocument("diff", { oldSideCommit: "c", files: [{ ...file, ...more }] });
    expect(diff({})).toBe(true);
    expect(diff({ previousPath: null })).toBe(true);
    for (const more of [{ status: "copied" }, { isBinary: "no" }, { hunks: [{ header: "@@", oldStart: 0, newStart: 1, lines: [1] }] }, { hunks: [{ header: "@@", lines: [] }] }, { previousPath: 3 }, { path: undefined }]) expect(diff(more), JSON.stringify(more)).toBe(false);
    for (const [kind, document] of [["diff", { files: [] }], ["diff", null], ["diff", []], ["probe", { root: "/r" }], ["commits", {}], ["commits", { commits: [{ hash: "a" }] }], ["commitHashes", { hashes: [1] }], ["branches", { branches: [{ name: "a", tipCommit: "b" }] }], ["workingTreeSummary", { filesChanged: 1 }], ["files", { paths: "a" }], ["file", { state: "odd" }], ["file", { state: "text", lines: "x" }], ["somethingNew", {}]] as const) {
      expect(isDocument(kind, document), `${kind} ${JSON.stringify(document)}`).toBe(false);
    }
  });
});

describe("a diff", () => {
  const line = (text: string) => hostHunk({ header: "@@ -0,0 +1 @@", oldStart: 0, newStart: 1, lines: [text] });

  // parity: P06-012, P06-147
  it("lists files folder first and in natural order whatever order Git used", () => {
    const paths = ["README.md", "src/file10.ts", "src/file2.ts", "src/lib/a.ts", "Package.swift"];
    const diff = reviewDiff({ kind: "branch" }, paths.map((path) => fileDiff({ path, status: "added", hunks: [line("+x")] })));
    expect(diff.files.map((file) => file.path)).toEqual(["src/lib/a.ts", "src/file2.ts", "src/file10.ts", "Package.swift", "README.md"]);
  });

  // parity: P06-013
  it("shows a path that arrives twice once, with both sides", () => {
    const diff = reviewDiff({ kind: "uncommitted" }, [
      fileDiff({ path: "link", status: "deleted", oldMode: "100644", hunks: [line("-old")] }),
      fileDiff({ path: "link", status: "added", newMode: "120000", hunks: [line("+target")] }),
    ]);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({ status: "modified", oldMode: "100644", newMode: "120000", additions: 1, deletions: 1 });
  });

  // parity: P06-014
  it("keeps a combining mark right after the marker with the text", () => {
    expect(line("+\u0301e").lines[0]).toEqual({ kind: "addition", oldNumber: 0, newNumber: 1, text: "\u0301e" });
  });

  // parity: P06-008
  it("numbers its new side in the newest version its scope names", () => {
    expect(scopeRevision({ kind: "branch" })).toBe("workingTree");
    expect(scopeRevision({ kind: "commit", hash: "c" })).toEqual({ commit: "c" });
    expect(scopeRevision({ kind: "range", from: "a", to: "b" })).toEqual({ commit: "b" });
    expect(scopeRevision({ kind: "range", from: "a" })).toBe("workingTree");
    expect(wireRevision({ commit: "b" })).toEqual({ kind: "commit", hash: "b" });
    expect(wireRevision("workingTree")).toBeUndefined();
  });

  // parity: P06-056, P07-074
  it("has another fingerprint after any change of content, mode, name, read state or scope", () => {
    const base = { path: "a", status: "modified", hunks: [line("+x")] } as const;
    const variants = [
      fileFingerprint(fileDiff(base), { kind: "uncommitted" }),
      fileFingerprint(fileDiff(base), { kind: "branch" }),
      fileFingerprint(fileDiff({ ...base, hunks: [line("+y")] }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, status: "added" }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, oldMode: "100644" }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, isBinary: true }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, newMode: "100755" }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, previousPath: "b" }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, isUnreadable: true }), { kind: "uncommitted" }),
      fileFingerprint(fileDiff({ ...base, isTruncated: true }), { kind: "uncommitted" }),
    ];
    expect(new Set(variants).size).toBe(variants.length);
    expect(fileFingerprint(fileDiff({ ...base, hunks: [line("+x")] }), { kind: "uncommitted" })).toBe(variants[0]);
  });

  // parity: P07-029
  it("equals itself read again, and not a diff with one other line", () => {
    const document = recorded[0]!;
    const read = () => diffFromDocument(document.document, document.scope);
    expect(sameDiff(read(), read())).toBe(true);
    const [first, ...rest] = read().files;
    const other = { ...read(), files: [fileDiff({ ...first!, hunks: [line("+something else")] }), ...rest] };
    expect(sameDiff(read(), other)).toBe(false);
  });

  // parity: P06-023
  it("tells the reader's kinds of failure apart and hides every other code", () => {
    expect(["notGitRepository", "noBranchBase", "resultTooLarge", "folderMissing", "gitFailed", "somethingNew"].map(loadFailure))
      .toEqual(["notGitRepository", "noBranchBase", "resultTooLarge", "folderMissing", "gitFailed", "gitFailed"]);
  });

  it("keeps the file's own counts when the wire's differ", () => {
    // parity: P06-015
    const file = fileDiffFromDocument({ path: "a", status: "modified", isBinary: false, isTruncated: true, isUnreadable: false, additions: 900, deletions: 0, hunks: [{ header: "@@ -0,0 +1 @@", oldStart: 0, newStart: 1, lines: ["+x"] }] });
    expect(file.additions).toBe(1);
  });
});
