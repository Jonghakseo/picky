import { describe, expect, it } from "vitest";
import {
  addedFileDiff,
  coalesceSamePath,
  hunkRanges,
  parseUnifiedDiff,
  unquoteGitPath,
  type RepositoryFileDiff,
  type RepositoryHunk,
} from "./unified-diff.js";

const patchOf = (lines: string[], eol = "\n"): string => lines.join(eol);

/** What a client does with a hunk: count from its start numbers, as the document's contract says. */
function numbered(hunk: RepositoryHunk): Array<{ kind: "context" | "addition" | "deletion"; old: number; new: number; text: string }> {
  let oldNumber = hunk.oldStart;
  let newNumber = hunk.newStart;
  return hunk.lines.map((line) => {
    const text = line.slice(1);
    if (line.startsWith("+")) {
      const entry = { kind: "addition" as const, old: 0, new: newNumber, text };
      newNumber += 1;
      return entry;
    }
    if (line.startsWith("-")) {
      const entry = { kind: "deletion" as const, old: oldNumber, new: 0, text };
      oldNumber += 1;
      return entry;
    }
    const entry = { kind: "context" as const, old: oldNumber, new: newNumber, text };
    oldNumber += 1;
    newNumber += 1;
    return entry;
  });
}

describe("parseUnifiedDiff", () => {
  it("keeps old and new line numbers across hunks of a modified file", () => {
    const files = parseUnifiedDiff(
      patchOf([
        "diff --git a/Sources/App.swift b/Sources/App.swift",
        "index 1111111..2222222 100644",
        "--- a/Sources/App.swift",
        "+++ b/Sources/App.swift",
        "@@ -10,3 +10,4 @@ struct App {",
        "     let a = 1",
        "-    let b = 2",
        "+    let b = 3",
        "+    let c = 4",
        "     let d = 5",
        "@@ -40,2 +41,2 @@ func run() {",
        '-    print("old")',
        '+    print("new")',
        "     return",
      ]),
    );

    expect(files).toHaveLength(1);
    const file = files[0]!;
    expect(file.path).toBe("Sources/App.swift");
    expect(file.status).toBe("modified");
    expect(file.additions).toBe(3);
    expect(file.deletions).toBe(2);
    expect(file.hunks.map((hunk) => hunk.header)).toEqual(["@@ -10,3 +10,4 @@ struct App {", "@@ -40,2 +41,2 @@ func run() {"]);
    const first = numbered(file.hunks[0]!);
    expect(first.map((line) => line.kind)).toEqual(["context", "deletion", "addition", "addition", "context"]);
    expect(first[1]).toMatchObject({ old: 11, new: 0 });
    expect(first[3]).toMatchObject({ new: 12, old: 0 });
    expect(first[4]).toMatchObject({ old: 12, new: 13 });
    const second = numbered(file.hunks[1]!);
    expect(second[0]!.old).toBe(40);
    expect(second[1]!.new).toBe(41);
    expect(second[2]).toMatchObject({ old: 41, new: 42 });
  });

  it("keeps a removed line that looks like a file header as hunk content", () => {
    // Removing the SQL comment `-- note` renders as `--- note`.
    const [file] = parseUnifiedDiff(
      patchOf([
        "diff --git a/query.sql b/query.sql",
        "--- a/query.sql",
        "+++ b/query.sql",
        "@@ -1,3 +1,3 @@",
        " select 1;",
        "--- note",
        "++++ plus",
        " select 2;",
      ]),
    );

    expect(file!.path).toBe("query.sql");
    expect(numbered(file!.hunks[0]!).map((line) => line.text)).toEqual(["select 1;", "-- note", "+++ plus", "select 2;"]);
    expect(file!.additions).toBe(1);
    expect(file!.deletions).toBe(1);
  });

  it("keeps the status and path of added, deleted, renamed and binary files", () => {
    const files = parseUnifiedDiff(
      patchOf([
        "diff --git a/new.txt b/new.txt",
        "new file mode 100644",
        "index 0000000..1111111",
        "--- /dev/null",
        "+++ b/new.txt",
        "@@ -0,0 +1,2 @@",
        "+one",
        "+two",
        "diff --git a/gone.txt b/gone.txt",
        "deleted file mode 100644",
        "index 1111111..0000000",
        "--- a/gone.txt",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-bye",
        "diff --git a/old/name.swift b/new/name.swift",
        "similarity index 90%",
        "rename from old/name.swift",
        "rename to new/name.swift",
        "index 1111111..2222222 100644",
        "--- a/old/name.swift",
        "+++ b/new/name.swift",
        "@@ -1 +1 @@",
        "-let x = 1",
        "+let x = 2",
        "diff --git a/logo.png b/logo.png",
        "index 1111111..2222222 100644",
        "Binary files a/logo.png and b/logo.png differ",
      ]),
    );

    expect(files.map((file) => file.path)).toEqual(["new.txt", "gone.txt", "new/name.swift", "logo.png"]);
    expect(files.map((file) => file.status)).toEqual(["added", "deleted", "renamed", "modified"]);
    expect(numbered(files[0]!.hunks[0]!).map((line) => line.new)).toEqual([1, 2]);
    expect(numbered(files[1]!.hunks[0]!)[0]!.old).toBe(1);
    expect(files[0]).toMatchObject({ newMode: "100644" });
    expect(files[1]).toMatchObject({ oldMode: "100644" });
    expect(files[2]!.previousPath).toBe("old/name.swift");
    expect(files[3]!.isBinary).toBe(true);
    expect(files[3]!.hunks).toEqual([]);
  });

  it("decodes paths with spaces, escapes and UTF-8 bytes", () => {
    const files = parseUnifiedDiff(
      patchOf([
        "diff --git a/docs/read me.md b/docs/read me.md",
        "--- a/docs/read me.md\t",
        "+++ b/docs/read me.md\t",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        'diff --git "a/tab\\there.txt" "b/tab\\there.txt"',
        '--- "a/tab\\there.txt"',
        '+++ "b/tab\\there.txt"',
        "@@ -1 +1 @@",
        "-a",
        "+b",
        'diff --git "a/\\355\\225\\234.txt" "b/\\355\\225\\234.txt"',
        'Binary files "a/\\355\\225\\234.txt" and "b/\\355\\225\\234.txt" differ',
        'diff --git "a/say \\"hi\\"\\342\\200\\224x\\\\y.txt" "b/say \\"hi\\"\\342\\200\\224x\\\\y.txt"',
        'Binary files "a/say \\"hi\\"\\342\\200\\224x\\\\y.txt" and "b/say \\"hi\\"\\342\\200\\224x\\\\y.txt" differ',
      ]),
    );

    expect(files.map((file) => file.path)).toEqual(["docs/read me.md", "tab\there.txt", "한.txt", 'say "hi"\u2014x\\y.txt']);
  });

  it("drops the no-newline marker instead of making it a line", () => {
    const [file] = parseUnifiedDiff(
      patchOf([
        "diff --git a/a.txt b/a.txt",
        "--- a/a.txt",
        "+++ b/a.txt",
        "@@ -1 +1 @@",
        "-old",
        "\\ No newline at end of file",
        "+new",
        "\\ No newline at end of file",
      ]),
    );

    expect(file!.hunks[0]!.lines).toEqual(["-old", "+new"]);
  });

  it("reports a mode-only change with both modes and no hunks", () => {
    const files = parseUnifiedDiff(patchOf(["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"]));

    expect(files).toHaveLength(1);
    expect(files[0]).toEqual({
      path: "run.sh",
      status: "modified",
      isBinary: false,
      isTruncated: false,
      isUnreadable: false,
      oldMode: "100644",
      newMode: "100755",
      hunks: [],
      additions: 0,
      deletions: 0,
    });
  });

  it("folds a file-to-symlink type change into one modified file with both sides, old first", () => {
    const files = parseUnifiedDiff(
      patchOf([
        "diff --git a/link b/link",
        "deleted file mode 100644",
        "index 1111111..0000000",
        "--- a/link",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-content",
        "diff --git a/link b/link",
        "new file mode 120000",
        "index 0000000..2222222",
        "--- /dev/null",
        "+++ b/link",
        "@@ -0,0 +1 @@",
        "+target",
        "\\ No newline at end of file",
      ]),
    );

    expect(files).toHaveLength(1);
    const file = files[0]!;
    expect(file).toMatchObject({ path: "link", status: "modified", oldMode: "100644", newMode: "120000", additions: 1, deletions: 1 });
    expect(file.hunks.map((hunk) => hunk.lines)).toEqual([["-content"], ["+target"]]);
  });

  it("finishes a hunk that a cut-short patch left unfinished and reads the next file", () => {
    const files = parseUnifiedDiff(
      patchOf([
        "diff --git a/a.txt b/a.txt",
        "--- a/a.txt",
        "+++ b/a.txt",
        "@@ -1,5 +1,5 @@",
        "-one",
        "+uno",
        "diff --git a/b.txt b/b.txt",
        "Binary files a/b.txt and b/b.txt differ",
      ]),
    );

    expect(files.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
    expect(files[0]!.hunks[0]!.lines).toEqual(["-one", "+uno"]);
    expect(files[1]!.isBinary).toBe(true);
  });

  it("strips the CR of CRLF patches from headers and hunk lines", () => {
    const [file, other] = parseUnifiedDiff(
      patchOf(
        [
          "diff --git a/c.txt b/c.txt",
          "--- a/c.txt",
          "+++ b/c.txt",
          "@@ -1,2 +1,2 @@",
          " one",
          "-two",
          "+tre",
          "diff --git a/d.txt b/d.txt",
          "Binary files a/d.txt and b/d.txt differ",
          "",
        ],
        "\r\n",
      ),
    );

    expect(file!.hunks[0]!.header).toBe("@@ -1,2 +1,2 @@");
    expect(file!.hunks[0]!.lines).toEqual([" one", "-two", "+tre"]);
    expect(other!.path).toBe("d.txt");
  });

  it("reads a line some tools strip to nothing as an empty context line", () => {
    const [file] = parseUnifiedDiff(
      patchOf(["diff --git a/e.txt b/e.txt", "--- a/e.txt", "+++ b/e.txt", "@@ -1,3 +1,3 @@", " a", "", "-b", "+c"]),
    );

    expect(file!.hunks[0]!.lines).toEqual([" a", " ", "-b", "+c"]);
    expect(numbered(file!.hunks[0]!).map((line) => [line.old, line.new])).toEqual([
      [1, 1],
      [2, 2],
      [3, 0],
      [0, 3],
    ]);
  });

  it("uses the rename target as the path for a pure rename without hunks", () => {
    const [file] = parseUnifiedDiff(
      patchOf([
        "diff --git a/old name.txt b/new name.txt",
        "similarity index 100%",
        "rename from old name.txt",
        "rename to new name.txt",
      ]),
    );

    expect(file).toMatchObject({ path: "new name.txt", previousPath: "old name.txt", status: "renamed", hunks: [] });
  });

  it("returns nothing for text that has no file header", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("@@ -1 +1 @@\n-a\n+b")).toEqual([]);
  });

  it("leaves absent optional fields out of the file instead of holding undefined", () => {
    const [file] = parseUnifiedDiff(
      patchOf(["diff --git a/a.txt b/a.txt", "--- a/a.txt", "+++ b/a.txt", "@@ -1 +1 @@", "-a", "+b"]),
    ) as [RepositoryFileDiff];

    for (const field of ["previousPath", "oldMode", "newMode"]) expect(field in file, field).toBe(false);
    expect(file).toEqual({
      path: "a.txt",
      status: "modified",
      isBinary: false,
      isTruncated: false,
      isUnreadable: false,
      hunks: [{ header: "@@ -1 +1 @@", oldStart: 1, newStart: 1, lines: ["-a", "+b"] }],
      additions: 1,
      deletions: 1,
    });
  });
});

describe("addedFileDiff", () => {
  it("shows an untracked file as additions, counting a last line without a newline", () => {
    const diff = addedFileDiff("notes.md", "one\r\ntwo\nthree", false);

    expect(diff.additions).toBe(3);
    expect(diff.status).toBe("added");
    expect(diff.hunks).toEqual([{ header: "@@ -0,0 +1,3 @@", oldStart: 0, newStart: 1, lines: ["+one", "+two", "+three"] }]);
    expect(addedFileDiff("empty", "", false).hunks).toEqual([]);
  });

  it("carries the truncation flag", () => {
    expect(addedFileDiff("big.txt", "a\n", true)).toMatchObject({ isTruncated: true, additions: 1 });
  });
});

describe("hunkRanges", () => {
  it.each([
    ["@@ -0,0 +1,3 @@", { oldStart: 0, oldCount: 0, newStart: 1, newCount: 3 }],
    ["@@ -5 +5 @@", { oldStart: 5, oldCount: 1, newStart: 5, newCount: 1 }],
    ["@@ -1,2 +3 @@ -x +y", { oldStart: 1, oldCount: 2, newStart: 3, newCount: 1 }],
    ["@@", { oldStart: 0, oldCount: 0, newStart: 0, newCount: 0 }],
    ["@@ -a,b +c,d @@", { oldStart: 0, oldCount: 0, newStart: 0, newCount: 0 }],
  ])("reads %s", (header, expected) => {
    expect(hunkRanges(header)).toEqual(expected);
  });
});

describe("coalesceSamePath", () => {
  it("merges same-path entries in first-appearance order and keeps the first mode and previous path", () => {
    const hunk = (line: string): RepositoryHunk => ({ header: "@@ -1 +1 @@", oldStart: 1, newStart: 1, lines: [line] });
    const base = { isBinary: false, isTruncated: false, isUnreadable: false, additions: 0, deletions: 0 } as const;
    const merged = coalesceSamePath([
      { ...base, path: "a", status: "modified", hunks: [hunk("-x")] },
      { ...base, path: "b", status: "added", hunks: [] },
      { ...base, path: "a", status: "modified", previousPath: "z", oldMode: "100644", isTruncated: true, hunks: [hunk("+y")] },
    ]);

    expect(merged.map((file) => file.path)).toEqual(["a", "b"]);
    expect(merged[0]).toMatchObject({
      status: "modified",
      previousPath: "z",
      oldMode: "100644",
      isTruncated: true,
      additions: 1,
      deletions: 1,
    });
    expect(merged[0]!.hunks.map((h) => h.lines[0])).toEqual(["-x", "+y"]);
  });
});

describe("unquoteGitPath", () => {
  it("leaves unquoted text alone and decodes quoted escapes", () => {
    expect(unquoteGitPath("plain.txt")).toBe("plain.txt");
    expect(unquoteGitPath('"a\\nb\\tc\\rd"')).toBe("a\nb\tc\rd");
    expect(unquoteGitPath('"\\355\\225\\234"')).toBe("한");
    expect(unquoteGitPath('"bad\\377byte"')).toBe("bad\uFFFDbyte");
  });
});
