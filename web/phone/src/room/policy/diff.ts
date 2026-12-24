/**
 * Reading the Host's `diff` repository document (contracts/repository/README.md) for the work panel's Changes tab.
 *
 * It is the answer the Mac's review window reads for the same scope, so the phone and the Mac show one diff. The gateway asks
 * for one of the window's two working scopes and passes the document on, reduced to a code when the question failed.
 */
export type DiffScope = "uncommitted" | "branch";

/** The Changes tab's three views: the two working scopes, and one commit picked from the list. */
export type ChangesScope = DiffScope | "commit";

/** `A`, `M`, `D`, `R` as the Host sends them; an untracked file is `added`, as on the Mac. */
export type DiffFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface DiffHunk {
  /** The whole `@@ -a,b +c,d @@ heading` line. */
  header: string;
  /** Each line keeps its marker: `+`, `-`, or a space. */
  lines: string[];
}

export interface DiffFile {
  path: string;
  previousPath?: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  /** An untracked file without read access: it has no hunks, which means "unknown", not "empty". */
  isUnreadable: boolean;
  /** Only the first part of the file is here (the document's own cut, or the phone's per-file limit). */
  isTruncated: boolean;
  hunks: DiffHunk[];
}

/** What the Changes tab shows for a document. The error states map to the Mac's own wording. */
export type DiffResult =
  | { kind: "files"; files: DiffFile[]; filesTruncated: boolean }
  | { kind: "notGitRepository" }
  | { kind: "noBranchBase" }
  | { kind: "tooLarge" }
  | { kind: "failed" };

const STATUSES: readonly DiffFileStatus[] = ["added", "modified", "deleted", "renamed"];

/** The one-letter git status the Mac's review window shows beside a file. */
export function diffStatusLetter(status: DiffFileStatus): string {
  switch (status) {
    case "added":
      return "A";
    case "modified":
      return "M";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
  }
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function parseHunks(value: unknown): DiffHunk[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const hunk = (entry !== null && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (typeof hunk.header !== "string") return [];
    const lines = Array.isArray(hunk.lines) ? hunk.lines.filter((line): line is string => typeof line === "string") : [];
    return [{ header: hunk.header, lines }];
  });
}

/**
 * Reads the Host's `diff` document. A failure of the question arrives as an error document with a code: a folder that is not a
 * repository (or is gone) reads as `notGitRepository`, a branch scope without a base as `noBranchBase`, an answer over the Host's
 * cap as `tooLarge`, and anything else, including a document that is no diff at all, as `failed`. It never throws.
 */
export function parseDiffResult(data: unknown): DiffResult {
  const record = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const error = record.error;
  if (error !== null && typeof error === "object") {
    switch ((error as Record<string, unknown>).code) {
      case "notGitRepository":
      case "folderMissing":
        return { kind: "notGitRepository" };
      case "noBranchBase":
        return { kind: "noBranchBase" };
      case "resultTooLarge":
        return { kind: "tooLarge" };
      default:
        return { kind: "failed" };
    }
  }
  if (record.kind !== "diff" || !Array.isArray(record.files)) return { kind: "failed" };
  const files = record.files.flatMap((entry): DiffFile[] => {
    const file = (entry !== null && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (typeof file.path !== "string" || file.path.length === 0) return [];
    return [
      {
        path: file.path,
        ...(typeof file.previousPath === "string" && file.previousPath.length > 0 ? { previousPath: file.previousPath } : {}),
        status: STATUSES.includes(file.status as DiffFileStatus) ? (file.status as DiffFileStatus) : "modified",
        additions: asNumber(file.additions),
        deletions: asNumber(file.deletions),
        isBinary: file.isBinary === true,
        isUnreadable: file.isUnreadable === true,
        isTruncated: file.isTruncated === true,
        hunks: parseHunks(file.hunks),
      },
    ];
  });
  return { kind: "files", files, filesTruncated: record.filesTruncated === true };
}

export type DiffLineKind = "add" | "remove" | "context";

/**
 * A hunk line is read by its marker alone. The Host's hunks hold no file headers, so a removed line such as `-- comment`
 * (written `--- comment`) is a removal, not metadata.
 */
export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

/** `+12 -3`, the same shorthand the HUD puts beside a changed file. */
export function changeCounts(additions: number, deletions: number): string {
  return `+${additions} -${deletions}`;
}

/** One row of the commit list (`PickyReviewCommit`), newest first. */
export interface DiffCommit {
  /** The full hash, which `session.commitDiff` takes. */
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  /** Milliseconds since the epoch; 0 when the Host sent none. */
  date: number;
  /** Already part of the branch base, so not new on this branch. */
  isInBase: boolean;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export type CommitsResult =
  | { kind: "commits"; commits: DiffCommit[] }
  | { kind: "notGitRepository" }
  | { kind: "failed" };

/**
 * Reads the Host's `commits` document. A folder that is not a repository (or is gone) reads as `notGitRepository`; any other failure,
 * including a document that is no commit list, as `failed`. A row without a full hash is dropped: nothing could be asked about it.
 */
export function parseCommitsResult(data: unknown): CommitsResult {
  const record = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const error = record.error;
  if (error !== null && typeof error === "object") {
    const code = (error as Record<string, unknown>).code;
    return code === "notGitRepository" || code === "folderMissing" ? { kind: "notGitRepository" } : { kind: "failed" };
  }
  if (record.kind !== "commits" || !Array.isArray(record.commits)) return { kind: "failed" };
  const commits = record.commits.flatMap((entry): DiffCommit[] => {
    const commit = (entry !== null && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (typeof commit.hash !== "string" || !/^[0-9a-f]{7,64}$/.test(commit.hash)) return [];
    return [
      {
        hash: commit.hash,
        shortHash: typeof commit.shortHash === "string" && commit.shortHash !== "" ? commit.shortHash : commit.hash.slice(0, 7),
        subject: typeof commit.subject === "string" ? commit.subject : "",
        author: typeof commit.author === "string" ? commit.author : "",
        date: asNumber(commit.date) * 1000,
        isInBase: commit.isInBase === true,
        filesChanged: asNumber(commit.filesChanged),
        additions: asNumber(commit.additions),
        deletions: asNumber(commit.deletions),
      },
    ];
  });
  return { kind: "commits", commits };
}

/**
 * The commit the list opens on: the newest one that is new on this branch, else the newest of all. The Mac's timeline likewise
 * opens on the branch's own work, not on the history it forked from.
 */
export function defaultCommitHash(commits: readonly DiffCommit[]): string | undefined {
  return (commits.find((commit) => !commit.isInBase) ?? commits[0])?.hash;
}

/** One hunk line with the numbers the Mac's review window prints beside it; a side the line is not on has none. */
export interface NumberedDiffLine {
  kind: DiffLineKind;
  oldNumber: number | null;
  newNumber: number | null;
  /** The line without its marker. */
  text: string;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Where a hunk starts on each side, read from its `@@ -a,b +c,d @@` header; `null` for a header that is not one. */
export function hunkStarts(header: string): { oldStart: number; newStart: number } | null {
  const match = HUNK_HEADER.exec(header);
  if (!match) return null;
  return { oldStart: Number(match[1]), newStart: Number(match[2]) };
}

/**
 * Numbers a hunk's lines from its header, as the Mac does (`PickyReviewHostDocuments.hunk`): a removed line takes the
 * next old number, an added line the next new one, a context line one of each. A header without numbers leaves every
 * line unnumbered rather than guessing.
 */
export function numberedHunkLines(hunk: DiffHunk): NumberedDiffLine[] {
  const starts = hunkStarts(hunk.header);
  let oldNumber = starts?.oldStart ?? 0;
  let newNumber = starts?.newStart ?? 0;
  return hunk.lines.map((line) => {
    const kind = diffLineKind(line);
    const text = line.slice(1);
    if (!starts) return { kind, oldNumber: null, newNumber: null, text };
    if (kind === "add") return { kind, oldNumber: null, newNumber: newNumber++, text };
    if (kind === "remove") return { kind, oldNumber: oldNumber++, newNumber: null, text };
    return { kind, oldNumber: oldNumber++, newNumber: newNumber++, text };
  });
}

/** Files with more changed lines than this start collapsed, as in the Mac's review window (`PickyReviewCollapsePolicy`). */
export const LARGE_DIFF_LINE_THRESHOLD = 800;

/**
 * What the panel draws open at first, in lines over every open file. The Mac's window draws only the rows on screen; the
 * panel draws every line of an open file, so past this the rest start collapsed and draw nothing until opened.
 */
export const INITIAL_OPEN_LINE_BUDGET = 1_000;

const GENERATED_FILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "Cargo.lock",
  "Podfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "poetry.lock",
  "Package.resolved",
  "go.sum",
]);

/** A lockfile, a minified or map file, or anything under `Generated/` or `dist/` (`PickyReviewCollapsePolicy.isGenerated`). */
export function isGeneratedPath(path: string): boolean {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (GENERATED_FILE_NAMES.has(name)) return true;
  if ([".xcstrings", ".min.js", ".min.css", ".map"].some((suffix) => name.endsWith(suffix))) return true;
  return parts.slice(0, -1).some((part) => part === "Generated" || part === "dist");
}

export type DiffCollapseReason = "large" | "generated";

/** Why the Mac starts this file collapsed, or `null`. A binary file has no lines either way. */
export function diffCollapseReason(file: DiffFile): DiffCollapseReason | null {
  if (file.isBinary) return null;
  if (isGeneratedPath(file.path)) return "generated";
  if (file.additions + file.deletions > LARGE_DIFF_LINE_THRESHOLD) return "large";
  return null;
}

/** The lines an open file draws: every hunk's header and lines. */
export function diffFileLineCount(file: DiffFile): number {
  return file.hunks.reduce((sum, hunk) => sum + 1 + hunk.lines.length, 0);
}

/**
 * The files open at first. The Mac's rule comes first (large and generated files start collapsed); then, from the top,
 * files open while the lines drawn stay within `INITIAL_OPEN_LINE_BUDGET`, and the first file that would pass it ends
 * the run. The first file the Mac would open is always open, whatever its size, so there is something to read.
 */
export function initiallyOpenFiles(files: readonly DiffFile[]): Set<string> {
  const open = new Set<string>();
  let drawn = 0;
  for (const file of files) {
    if (diffCollapseReason(file) !== null) continue;
    const lines = diffFileLineCount(file);
    if (open.size > 0 && drawn + lines > INITIAL_OPEN_LINE_BUDGET) break;
    open.add(file.path);
    drawn += lines;
  }
  return open;
}
