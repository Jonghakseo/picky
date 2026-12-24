/**
 * Hunks and files built from the Host's lines, and the order the window shows files in.
 * Ports `PickyReviewHunk`, `PickyReviewFileDiff` and `PickyReviewDiff` (PickyReviewModels.swift) and the hunk numbering of
 * PickyReviewHostDocuments.swift.
 */
import { ContentHash } from "./hash";
import { buildTree } from "./tree";
import { EMPTY_TREE, type DiffHunk, type DiffLine, type FileDiff, type ReviewDiff, type ReviewScope } from "./types";

const [PLUS, MINUS] = [43, 45];

/** A hunk whose lines are built when something first reads them: a 64 MiB diff is mostly collapsed files. */
class HostHunk implements DiffHunk {
  private built?: readonly DiffLine[];
  private id?: string;

  constructor(readonly header: string, private readonly oldStart: number, private readonly newStart: number, private readonly marked: readonly string[]) {}

  get lineCount(): number {
    return this.marked.length;
  }

  /** Numbers come from walking the markers. The marker is one UTF-16 unit, so a combining mark after it stays with the text. */
  get lines(): readonly DiffLine[] {
    if (this.built) return this.built;
    let [oldNumber, newNumber] = [this.oldStart, this.newStart];
    this.built = this.marked.map((line): DiffLine => {
      const text = line.slice(1);
      const marker = line.charCodeAt(0);
      if (marker === PLUS) return { kind: "addition", oldNumber: 0, newNumber: newNumber++, text };
      if (marker === MINUS) return { kind: "deletion", oldNumber: oldNumber++, newNumber: 0, text };
      return { kind: "context", oldNumber: oldNumber++, newNumber: newNumber++, text };
    });
    return this.built;
  }

  get contentId(): string {
    if (this.id === undefined) {
      const hash = new ContentHash().add(this.header);
      for (const line of this.marked) hash.add(line);
      this.id = hash.value();
    }
    return this.id;
  }

  count(marker: number): number {
    let total = 0;
    for (const line of this.marked) if (line.charCodeAt(0) === marker) total += 1;
    return total;
  }
}

export function hostHunk(hunk: { header: string; oldStart: number; newStart: number; lines: readonly string[] }): DiffHunk {
  return new HostHunk(hunk.header, hunk.oldStart, hunk.newStart, hunk.lines);
}

const MARKERS = { addition: "+", deletion: "-", context: " " } as const;

/** A hunk from lines that are already numbered: hunks joined by revealed lines. */
export function numberedHunk(header: string, lines: readonly DiffLine[]): DiffHunk {
  let id: string | undefined;
  return {
    header,
    lines,
    lineCount: lines.length,
    get contentId() {
      if (id === undefined) {
        const hash = new ContentHash().add(header);
        for (const line of lines) hash.add(MARKERS[line.kind] + line.text);
        id = hash.value();
      }
      return id;
    },
  };
}

function countLines(hunks: readonly DiffHunk[], kind: "addition" | "deletion"): number {
  let total = 0;
  for (const hunk of hunks) {
    if (hunk instanceof HostHunk) total += hunk.count(kind === "addition" ? PLUS : MINUS);
    else for (const line of hunk.lines) if (line.kind === kind) total += 1;
  }
  return total;
}

export type FileDiffInit = Pick<FileDiff, "path" | "status" | "hunks"> & Partial<Omit<FileDiff, "additions" | "deletions">>;

/** The shown counts come from the lines, not from the wire. */
export function fileDiff(init: FileDiffInit): FileDiff {
  return {
    isBinary: false,
    isTruncated: false,
    isUnreadable: false,
    ...init,
    additions: countLines(init.hunks, "addition"),
    deletions: countLines(init.hunks, "deletion"),
  };
}

/** Git writes a type change (file to symlink) as two entries: one file, the old side's lines first. */
function mergeFiles(first: FileDiff, second: FileDiff): FileDiff {
  const replaced = (first.status === "deleted" && second.status === "added") || (first.status === "added" && second.status === "deleted");
  const previousPath = first.previousPath ?? second.previousPath;
  const oldMode = first.oldMode ?? second.oldMode;
  const newMode = first.newMode ?? second.newMode;
  return fileDiff({
    path: first.path,
    ...(previousPath === undefined ? {} : { previousPath }),
    status: replaced ? "modified" : first.status,
    isBinary: first.isBinary || second.isBinary,
    isTruncated: first.isTruncated || second.isTruncated,
    isUnreadable: first.isUnreadable || second.isUnreadable,
    ...(oldMode === undefined ? {} : { oldMode }),
    ...(newMode === undefined ? {} : { newMode }),
    hunks: [...first.hunks, ...second.hunks],
  });
}

/** Every path once, in the sidebar's folder-first order, whatever order Git used. */
export function reviewDiff(scope: ReviewScope, files: readonly FileDiff[], oldSideCommit: string = EMPTY_TREE, locale?: string): ReviewDiff {
  const byPath = new Map<string, FileDiff>();
  for (const file of files) {
    const known = byPath.get(file.path);
    byPath.set(file.path, known ? mergeFiles(known, file) : file);
  }
  const order = buildTree([...byPath.keys()], locale).flatMap((node) => node.filePaths);
  return { scope, files: order.map((path) => byPath.get(path)!), oldSideCommit };
}

/** Whether two diffs show the same thing, so a refresh with nothing new moves no row. */
export function sameDiff(a: ReviewDiff, b: ReviewDiff): boolean {
  return a === b || (a.oldSideCommit === b.oldSideCommit && a.files.length === b.files.length
    && fileSetKey(a) === fileSetKey(b) && a.files.every((file, index) => fileFingerprint(file, a.scope) === fileFingerprint(b.files[index]!, b.scope)));
}

function fileSetKey(diff: ReviewDiff): string {
  return diff.files.map((file) => `${file.path}\u0000${file.additions}\u0000${file.deletions}`).join("\n");
}

/**
 * Names a file's diff content in a scope. A viewed mark lasts only while it stays the same (`PickyReviewViewedPolicy`): a new
 * mode, name, read state or line brings the file back.
 */
export function fileFingerprint(file: FileDiff, scope: ReviewScope): string {
  const hash = new ContentHash().add(JSON.stringify([scope, file.status, file.previousPath, file.isBinary, file.isTruncated, file.isUnreadable, file.oldMode, file.newMode]));
  for (const hunk of file.hunks) hash.add(hunk.contentId);
  return hash.value();
}

export function changedLineCount(file: FileDiff): number {
  return file.additions + file.deletions;
}

export interface HunkRanges {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}

/** The numbers in `@@ -a[,b] +c[,d] @@`; an omitted count means one line. A side without lines names the line before the change. */
export function hunkRanges(header: string): HunkRanges {
  const parts = header.split(" ").filter((part) => part !== "");
  const parse = (part: string | undefined): [number, number] => {
    if (part === undefined) return [0, 0];
    const [start, count] = part.slice(1).split(",");
    return [Number.parseInt(start ?? "", 10) || 0, count === undefined ? 1 : Number.parseInt(count, 10) || 0];
  };
  const [oldStart, oldCount] = parse(parts.find((part) => part.startsWith("-")));
  const [newStart, newCount] = parse(parts.find((part) => part.startsWith("+")));
  return { oldStart, oldCount, newStart, newCount };
}
