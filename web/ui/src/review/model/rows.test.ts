import { describe, expect, it } from "vitest";
import { changeMarks, neighborBlock, NO_MARKS } from "./change-marks";
import { fileDiff, numberedHunk } from "./diff";
import { draftAnchor, draftExcerpt } from "./draft-anchor";
import { changedWords, diffTokens, linePartners, splitRows } from "./inline-diff";
import { collapseReason, startsCollapsed } from "./policies";
import { buildDiffRows, buildFileRows, type ReviewRow, type RowCache } from "./rows";
import { anchorCovers, anchorIsVisible, filesNumbering, lineAnchor, numberedAnchor, type DiffLine, type FileDiff, type LineAnchor, type Numbering, type ReviewComment, type ReviewDraft } from "./types";

const context = (oldNumber: number, newNumber: number, text = "x"): DiffLine => ({ kind: "context", oldNumber, newNumber, text });
const removed = (oldNumber: number, text = "x"): DiffLine => ({ kind: "deletion", oldNumber, newNumber: 0, text });
const inserted = (newNumber: number, text = "x"): DiffLine => ({ kind: "addition", oldNumber: 0, newNumber, text });
const comment = (id: string, anchor: Parameters<typeof lineAnchor>[0]): ReviewComment => ({ id, anchor: lineAnchor(anchor), excerpt: "", text: id, isSent: false });

const UNCOMMITTED: Numbering = { oldSide: { commit: "head" }, newSide: "workingTree" };
const BRANCH: Numbering = { oldSide: { commit: "fork-point" }, newSide: "workingTree" };

/** Unchanged 10, removed 11, added 11 and 12, unchanged 12/13. */
const edited = fileDiff({ path: "Sources/App.swift", status: "modified", hunks: [numberedHunk("@@ -10,3 +10,4 @@", [context(10, 10), removed(11), inserted(11), inserted(12), context(12, 13)])] });
/** Unchanged 1, removed 2 and 3, added 2, unchanged 4/3, added 4. */
const block = fileDiff({ path: "src/app.ts", status: "modified", hunks: [numberedHunk("@@ -1,4 +1,4 @@", [context(1, 1, "a"), removed(2, "b"), removed(3, "c"), inserted(2, "B"), context(4, 3, "d"), inserted(4, "e")])] });
const changed = (path: string, count: number, more: Partial<FileDiff> = {}): FileDiff =>
  fileDiff({ path, status: "added", hunks: count === 0 ? [] : [numberedHunk("@@", Array.from({ length: count }, (_, index) => inserted(index + 1)))], ...more });

const rows = (files: FileDiff[], more: Partial<Parameters<typeof buildDiffRows>[0]> = {}): ReviewRow[] =>
  buildDiffRows({ files, numbering: UNCOMMITTED, layout: "unified", collapsedPaths: new Set(), comments: [], ...more }).flatMap((segment) => segment.rows);
/** A short name per row, so an expected list reads like the screen. */
const names = (list: readonly ReviewRow[]): string[] =>
  list.map((row) => (row.type === "line" ? `${row.line}` : row.type === "split" ? `${row.left ?? "-"}|${row.right ?? "-"}` : row.type === "comment" ? `#${row.id}` : row.type === "fileLine" ? `${row.line}` : row.type));

describe("files that start folded", () => {
  // parity: P06-045, P07-071
  it("are the large and the generated ones", () => {
    for (const file of [changed("big.swift", 801), changed("agentd/pnpm-lock.yaml", 3), changed("Picky/Localizable.xcstrings", 3), changed("web/dist/index.js", 3), changed("a/Generated/b.swift", 1), changed("app.min.css", 1), changed("app.js.map", 1), changed("go.sum", 1)]) {
      expect(startsCollapsed(file), file.path).toBe(true);
    }
    for (const file of [changed("medium.swift", 800), changed("dist", 1), changed("src/distance.ts", 1), changed("logo.png", 0, { isBinary: true })]) expect(startsCollapsed(file), file.path).toBe(false);
    expect(collapseReason(changed("logo.png", 0, { isBinary: true }))).toBe("binary");
  });

  // parity: P06-044, P06-046, P06-033
  it("show a notice in place of their lines", () => {
    const files = [changed("agentd/pnpm-lock.yaml", 5), changed("logo.png", 0, { isBinary: true })];
    expect(names(rows(files, { collapsedPaths: new Set(["agentd/pnpm-lock.yaml"]) }))).toEqual(["fileHeader", "notice", "gap", "fileHeader", "notice", "gap"]);
  });

  // parity: P06-044
  it("show only the header when the reviewer folded them", () => {
    expect(names(rows([edited], { collapsedPaths: new Set([edited.path]) }))).toEqual(["fileHeader", "gap"]);
  });

  // parity: P06-047
  it("say why a file has no lines even when it is folded", () => {
    expect(names(rows([changed("empty.txt", 0)], { collapsedPaths: new Set(["empty.txt"]) }))).toEqual(["fileHeader", "notice", "gap"]);
  });

  // parity: P06-048
  it("still say that a file was cut, folded or not", () => {
    const cut = changed("notes.log", 900, { isTruncated: true });
    expect(names(rows([cut])).slice(-2)).toEqual(["truncated", "gap"]);
    expect(names(rows([cut], { collapsedPaths: new Set([cut.path]) }))).toEqual(["fileHeader", "notice", "truncated", "gap"]);
  });
});

describe("a path of a generated file", () => {
  // parity: P06-045
  it.each([
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "Cargo.lock", "Podfile.lock", "Gemfile.lock", "composer.lock", "poetry.lock", "Package.resolved", "go.sum",
    "Localizable.xcstrings", "app.min.js", "app.min.css", "app.js.map", "Generated/a.swift", "dist/a.js",
  ])("is %s, at the root and deeper", (path) => {
    for (const at of [path, `deep/folder/${path}`]) expect([collapseReason(changed(at, 1)), startsCollapsed(changed(at, 1))], at).toEqual(["generated", true]);
  });

  // parity: P06-045
  it.each(["package-lock.json.ts", "my-yarn.lock", "yarn.lock.md", "a.xcstrings.txt", "min.js", "map", "generated/a.swift", "Generated", "dist", "distribution/a.js", "cargo.lock"])("is not %s", (path) => {
    expect(startsCollapsed(changed(path, 1))).toBe(false);
  });
});

describe("comments in the diff", () => {
  // parity: P06-079, P06-009
  it("follow the last line they cover, on their side", () => {
    const comments = [
      comment("new", { path: edited.path, side: "new", startLine: 11, endLine: 12 }),
      comment("old", { path: edited.path, side: "old", startLine: 11, endLine: 11, revision: { commit: "head" } }),
      comment("elsewhere", { path: "Other.swift", side: "new", startLine: 12, endLine: 12 }),
    ];
    expect(names(rows([edited], { comments }))).toEqual(["fileHeader", "hunk", "0", "1", "#old", "2", "3", "#new", "4", "gap"]);
  });

  // parity: P06-010, P07-139
  it("on removed lines show only where the same commit numbers them", () => {
    const comments = [
      comment("why remove", { path: edited.path, side: "old", startLine: 11, endLine: 11, revision: { commit: "head" } }),
      comment("nice", { path: edited.path, side: "new", startLine: 12, endLine: 12 }),
    ];
    expect(names(rows([edited], { comments }))).toEqual(expect.arrayContaining(["#why remove", "#nice"]));
    // Line 11 of the fork point is another line; comments on the working tree still match.
    const other = names(rows([edited], { comments, numbering: BRANCH }));
    expect(other).toContain("#nice");
    expect(other).not.toContain("#why remove");
  });

  // parity: P06-038, P06-079
  it("follow their side in both layouts", () => {
    const comments = [
      comment("removed", { path: block.path, side: "old", startLine: 2, endLine: 3, revision: { commit: "head" } }),
      comment("left of d", { path: block.path, side: "old", startLine: 4, endLine: 4, revision: { commit: "head" } }),
      comment("added", { path: block.path, side: "new", startLine: 2, endLine: 2 }),
    ];
    expect(names(rows([block], { comments, layout: "split" }))).toEqual(["fileHeader", "hunk", "0|0", "1|3", "#added", "2|-", "#removed", "4|4", "#left of d", "-|5", "gap"]);
    expect(names(rows([block], { comments }))).toEqual(["fileHeader", "hunk", "0", "1", "2", "#removed", "3", "#added", "4", "#left of d", "5", "gap"]);
  });

  // parity: P06-080
  it("give way to their editor, which only the viewer that opened it shows", () => {
    const saved = comment("saved", { path: edited.path, side: "new", startLine: 13, endLine: 13 });
    const editing: ReviewDraft = { editingCommentId: "saved", anchor: saved.anchor, excerpt: "", origin: "changes" };
    expect(names(rows([edited], { comments: [saved], draft: editing }))).toEqual(["fileHeader", "hunk", "0", "1", "2", "3", "4", "draft", "gap"]);
    const lines = Array.from({ length: 20 }, () => "x");
    const inFiles = (draft: ReviewDraft): string[] => names(buildFileRows({ path: edited.path, lines, numbering: filesNumbering("workingTree"), comments: [saved], draft }).rows);
    expect(inFiles(editing)).toHaveLength(20);
    const own: ReviewDraft = { anchor: saved.anchor, excerpt: "", origin: "files" };
    expect(inFiles(own).slice(12, 16)).toEqual(["13", "#saved", "draft", "14"]);
    expect(names(rows([edited], { draft: own }))).not.toContain("draft");
  });

  it("rebuild one file and reuse the rows of the others", () => {
    const cache: RowCache = new Map();
    const build = (comments: ReviewComment[]) => buildDiffRows({ files: [edited, block], numbering: UNCOMMITTED, layout: "unified", collapsedPaths: new Set(), comments }, cache);
    const before = build([]);
    const after = build([comment("c", { path: block.path, side: "new", startLine: 2, endLine: 2 })]);
    expect(after[0]).toBe(before[0]);
    expect(names(after[1]!.rows)).toContain("#c");
    expect(names(build([])[1]!.rows)).toEqual(names(before[1]!.rows));
  });
});

describe("where a new comment points", () => {
  // parity: P06-074
  it("prefers the new side in one column, so it also shows in Files", () => {
    expect(draftAnchor({ path: "a" }, [removed(11), inserted(11), inserted(12)])).toEqual(lineAnchor({ path: "a", side: "new", startLine: 11, endLine: 12 }));
    expect(draftAnchor({ path: "a" }, [removed(4), removed(5)])).toEqual(lineAnchor({ path: "a", side: "old", startLine: 4, endLine: 5 }));
  });

  // parity: P06-074
  it("keeps to the half the selection started in", () => {
    const { lines } = block.hunks[0]!;
    expect(draftAnchor({ path: "f" }, [lines[2]!, lines[4]!], "old")).toEqual(lineAnchor({ path: "f", side: "old", startLine: 3, endLine: 4 }));
    expect(draftAnchor({ path: "f" }, [lines[3]!, lines[4]!, lines[5]!], "new")).toEqual(lineAnchor({ path: "f", side: "new", startLine: 2, endLine: 4 }));
    expect(draftAnchor({ path: "f" }, [lines[3]!], "old")).toBeUndefined();
  });

  // parity: P06-011
  it("carries a renamed file's old name on the old side only", () => {
    const renamed = { path: "new/name.swift", previousPath: "old/name.swift" };
    expect(draftAnchor(renamed, [removed(5)])).toMatchObject({ path: "new/name.swift", sourcePath: "old/name.swift", side: "old" });
    expect(draftAnchor(renamed, [inserted(7)])?.sourcePath).toBeUndefined();
    expect(lineAnchor({ path: "a", sourcePath: "a", side: "old", startLine: 1, endLine: 1 }).sourcePath).toBeUndefined();
  });

  // parity: P06-085
  it("quotes the first three lines, trimmed", () => {
    expect(draftExcerpt(["  let a = 1", "\tb  ", "", "d"])).toBe("let a = 1\nb\n");
    // Every character of `CharacterSet.whitespaces`, and nothing inside the line.
    for (const space of [..."\t \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u202f\u205f\u3000"]) expect(draftExcerpt([`${space}${space}a${space}b${space}`]), space.codePointAt(0)!.toString(16)).toBe(`a${space}b`);
    for (const other of [..."\n\r\v\f\u2028\ufeff"]) expect(draftExcerpt([`${other}a${other}`])).toBe(`${other}a${other}`);
  });

  // parity: P06-009, P06-010
  it("matches only the version its numbers count in", () => {
    const at = (side: "old" | "new", revision: LineAnchor["revision"]): LineAnchor => ({ path: "a", side, startLine: 1, endLine: 3, revision });
    const c1: Numbering = { oldSide: { commit: "c0" }, newSide: { commit: "c1" } };
    const c2: Numbering = { oldSide: { commit: "c1" }, newSide: { commit: "c2" } };
    expect(anchorCovers(at("new", { commit: "c1" }), "a", "new", 2, c1)).toBe(true);
    expect(anchorCovers(at("new", { commit: "c1" }), "a", "new", 2, c2)).toBe(false);
    expect(anchorCovers(at("new", "workingTree"), "a", "new", 2, c1)).toBe(false);
    // Lines removed from c1 show wherever c1 is the old side, such as the next commit's diff.
    expect(anchorCovers(at("old", { commit: "c1" }), "a", "old", 2, c2)).toBe(true);
    expect(anchorIsVisible(at("old", { commit: "c1" }), filesNumbering({ commit: "c1" }))).toBe(false);
    expect(numberedAnchor(at("old", "workingTree"), filesNumbering("workingTree"))).toBeUndefined();
  });
});

describe("side by side", () => {
  // parity: P06-038
  it("pairs removed and added lines in order and leaves the shorter side empty", () => {
    expect(splitRows(block.hunks[0]!)).toEqual([{ left: 0, right: 0 }, { left: 1, right: 3 }, { left: 2 }, { left: 4, right: 4 }, { right: 5 }]);
    expect([...linePartners(block.hunks[0]!)]).toEqual([[1, 3], [3, 1]]);
  });
});

describe("changed words", () => {
  // parity: P06-039, P06-040
  it("are found between paired lines", () => {
    expect(changedWords("let total = compute(price)", "let total = compute(price, tax)")).toEqual({ old: [], new: [[25, 30]] });
    expect(changedWords("import styled from 'styled-components';", "import { css } from 'styled-components';")).toEqual({ old: [[7, 13]], new: [[7, 14]] });
    expect(changedWords("// 기존 값을 쓴다", "// 새 값을 쓴다")).toEqual({ old: [[3, 5]], new: [[3, 4]] });
    expect(changedWords("same", "same")).toEqual({ old: [], new: [] });
  });

  // parity: P06-040
  it("stay plain in rewrites and very long lines, and tint an indentation change", () => {
    expect(changedWords("return a", "throw ValidationError.missingField(name)")).toBeUndefined();
    expect(changedWords("a".repeat(1_001), "a")).toBeUndefined();
    expect(changedWords("a ".repeat(500), `${"a ".repeat(499)}b `)).toBeDefined();
    expect(changedWords("  return value", "    return value")).toEqual({ old: [[0, 2]], new: [[0, 4]] });
  });

  it("never split a character made of several code points", () => {
    expect(diffTokens("a 👨‍👩‍👧 b")).toEqual(["a", " ", "👨‍👩‍👧", " ", "b"]);
  });
});

describe("marks in the whole file", () => {
  const file = fileDiff({
    path: "a.swift", status: "modified", hunks: [
      numberedHunk("@@ -1,6 +1,7 @@", [context(1, 1), inserted(2), context(2, 3), removed(3), inserted(4), context(4, 5), removed(5), context(6, 6)]),
      numberedHunk("@@ -20,1 +21,0 @@", [removed(20)]),
    ],
  });

  // parity: P06-106, P06-105
  it("tell added, modified and removed lines apart", () => {
    const marks = changeMarks(file);
    expect([...marks.marks]).toEqual([[2, "added"], [4, "modified"]]);
    // The hunk that only removes (`+21,0`) removed lines after line 21.
    expect([...marks.removedBefore]).toEqual([[6, 1], [22, 1]]);
    expect(marks.blockStarts).toEqual([2, 4, 6, 22]);
    expect(changeMarks(undefined)).toBe(NO_MARKS);
  });

  // parity: P07-089
  it("lead to the neighboring block and wrap around", () => {
    const marks = changeMarks(file);
    expect(neighborBlock(marks, 2, "next")).toBe(6);
    expect(neighborBlock(marks, 2, "previous")).toBe(4);
    expect(neighborBlock(marks, 30, "next")).toBe(2);
    expect(neighborBlock({ ...marks, blockStarts: [9] }, 1, "previous")).toBe(9);
  });
});
