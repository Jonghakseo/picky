/**
 * Reading the Host's `diff` repository document (contracts/repository/README.md) for the work panel's Changes tab.
 *
 * It is the answer the Mac's review window reads for the same scope, so the phone and the Mac show one diff. The gateway asks
 * for one of the window's two working scopes and passes the document on, reduced to a code when the question failed.
 */
export type DiffScope = "uncommitted" | "branch";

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
