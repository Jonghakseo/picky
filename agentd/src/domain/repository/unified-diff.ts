// Parses `git diff` output into per-file hunks, as the Mac review window did
// until step 3a-3c deleted its parser (Picky/HUD/Review/PickyUnifiedDiffParser.swift). Hunk bodies are read by
// the counts in each `@@` header, so a removed line such as `-- comment`
// (rendered `--- comment`) is never mistaken for a file header.
//
// The result is the diff document of docs/multi-platform-plan.md section 7
// (contracts/repository/README.md): plain data with a fixed key order, and
// absent optional fields left out.

import { splitTextLines } from "./file-content.js";
import { parseInteger } from "./git-output.js";

export type RepositoryFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface RepositoryHunk {
  /** The full `@@ -a,b +c,d @@ heading` line, CR stripped. */
  header: string;
  oldStart: number;
  newStart: number;
  /**
   * Hunk content, each line keeping its marker: `+`, `-`, or ` ` (context).
   * `\ No newline at end of file` lines are dropped, an empty line is context
   * written as ` `, and a trailing CR is stripped.
   */
  lines: string[];
}

export interface RepositoryFileDiff {
  path: string;
  previousPath?: string;
  status: RepositoryFileStatus;
  isBinary: boolean;
  /** An untracked file over the read cap: only its first part is shown. */
  isTruncated: boolean;
  /** An untracked file without read access: empty hunks mean "unknown". */
  isUnreadable: boolean;
  oldMode?: string;
  newMode?: string;
  hunks: RepositoryHunk[];
  additions: number;
  deletions: number;
}

export interface RepositoryDiffDocument {
  kind: "diff";
  /** The resolved commit the old side's numbers count in, or git's empty tree. */
  oldSideCommit: string;
  files: RepositoryFileDiff[];
  /** Present (true) only when the query's `limits` left files out; the document then lists the first ones. */
  filesTruncated?: boolean;
}

export interface RepositoryFileDiffInit {
  path: string;
  previousPath?: string;
  status: RepositoryFileStatus;
  isBinary?: boolean;
  isTruncated?: boolean;
  isUnreadable?: boolean;
  oldMode?: string;
  newMode?: string;
  hunks: RepositoryHunk[];
}

/** Builds a file entry with the fixed key order and the +/- totals of its hunks. */
export function buildFileDiff(init: RepositoryFileDiffInit): RepositoryFileDiff {
  let additions = 0;
  let deletions = 0;
  for (const hunk of init.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }
  return {
    path: init.path,
    ...(init.previousPath === undefined ? {} : { previousPath: init.previousPath }),
    status: init.status,
    isBinary: init.isBinary ?? false,
    isTruncated: init.isTruncated ?? false,
    isUnreadable: init.isUnreadable ?? false,
    ...(init.oldMode === undefined ? {} : { oldMode: init.oldMode }),
    ...(init.newMode === undefined ? {} : { newMode: init.newMode }),
    hunks: init.hunks,
    additions,
    deletions,
  };
}

/**
 * Entries that share a path become one, in the order the path first appears.
 * Git emits two entries for a type change (regular file to symlink): a deletion
 * of the old object and an addition of the new one. Both sides' lines and modes
 * are kept, old side first.
 */
export function coalesceSamePath(files: readonly RepositoryFileDiff[]): RepositoryFileDiff[] {
  const indexByPath = new Map<string, number>();
  const result: RepositoryFileDiff[] = [];
  for (const file of files) {
    const index = indexByPath.get(file.path);
    if (index === undefined) {
      indexByPath.set(file.path, result.length);
      result.push(file);
    } else {
      result[index] = mergeSamePath(result[index] as RepositoryFileDiff, file);
    }
  }
  return result;
}

function mergeSamePath(first: RepositoryFileDiff, other: RepositoryFileDiff): RepositoryFileDiff {
  const isTypeChange =
    (first.status === "deleted" && other.status === "added") || (first.status === "added" && other.status === "deleted");
  return buildFileDiff({
    path: first.path,
    previousPath: first.previousPath ?? other.previousPath,
    status: isTypeChange ? "modified" : first.status,
    isBinary: first.isBinary || other.isBinary,
    isTruncated: first.isTruncated || other.isTruncated,
    isUnreadable: first.isUnreadable || other.isUnreadable,
    oldMode: first.oldMode ?? other.oldMode,
    newMode: first.newMode ?? other.newMode,
    hunks: [...first.hunks, ...other.hunks],
  });
}

export function parseUnifiedDiff(patch: string): RepositoryFileDiff[] {
  const files: RepositoryFileDiff[] = [];
  let file: FileBuilder | undefined;
  let hunk: HunkBuilder | undefined;

  const closeHunk = (): void => {
    if (hunk) file?.hunks.push(hunk.build());
    hunk = undefined;
  };
  const closeFile = (): void => {
    closeHunk();
    const finished = file?.build();
    if (finished) files.push(finished);
    file = undefined;
  };

  for (const line of splitPatchLines(patch)) {
    if (hunk?.expectsMoreLines) {
      if (hunk.consume(line)) continue;
      // A header-shaped line before the counts are met means the patch was cut
      // short; finish the hunk and read the line as metadata.
      closeHunk();
    } else if (hunk && line.startsWith("\\")) {
      // "\ No newline at end of file" trails the last line of a hunk.
      continue;
    }

    if (line.startsWith("diff --git ")) {
      closeFile();
      file = new FileBuilder(headerPath(line.slice("diff --git ".length)));
      continue;
    }
    if (!file) continue;

    if (line.startsWith("@@")) {
      closeHunk();
      hunk = new HunkBuilder(line);
    } else {
      applyFileMetadata(file, line);
    }
  }
  closeFile();
  return coalesceSamePath(files);
}

/** One header line between `diff --git` and the first hunk. */
function applyFileMetadata(file: FileBuilder, line: string): void {
  if (line.startsWith("new file mode")) {
    file.status = "added";
    file.newMode = modeValue(line, "new file mode");
  } else if (line.startsWith("deleted file mode")) {
    file.status = "deleted";
    file.oldMode = modeValue(line, "deleted file mode");
  } else if (line.startsWith("old mode ")) {
    file.oldMode = line.slice("old mode ".length);
  } else if (line.startsWith("new mode ")) {
    file.newMode = line.slice("new mode ".length);
  } else if (line.startsWith("rename from ")) {
    file.previousPath = unquoteGitPath(line.slice("rename from ".length));
    file.status = "renamed";
  } else if (line.startsWith("rename to ")) {
    file.renamedPath = unquoteGitPath(line.slice("rename to ".length));
    file.status = "renamed";
  } else if (line.startsWith("--- ")) {
    file.oldPath = markerPath(line.slice(4), "a/");
  } else if (line.startsWith("+++ ")) {
    file.newPath = markerPath(line.slice(4), "b/");
  } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
    file.isBinary = true;
  }
}

/**
 * A text file git does not track yet, shown as an addition of every line.
 * Line counting matches the chip: a final line without a newline counts.
 */
export function addedFileDiff(path: string, text: string, isTruncated: boolean): RepositoryFileDiff {
  const lines = splitTextLines(text);
  const hunks: RepositoryHunk[] =
    lines.length === 0
      ? []
      : [
          {
            header: `@@ -0,0 +1,${lines.length} @@`,
            oldStart: 0,
            newStart: 1,
            lines: lines.map((line) => `+${line}`),
          },
        ];
  return buildFileDiff({ path, status: "added", isTruncated, hunks });
}

export interface HunkRanges {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/**
 * `@@ -a[,b] +c[,d] @@ ...`; an omitted count means one line. When a side has
 * no lines, its start is the line just before the change.
 */
export function hunkRanges(header: string): HunkRanges {
  const parts = header.split(" ").filter((part) => part !== "");
  const read = (part: string | undefined): [number, number] => {
    if (part === undefined) return [0, 0];
    const fields = part.slice(1).split(",");
    const start = parseInteger(fields[0]) ?? 0;
    const count = fields.length > 1 ? (parseInteger(fields[1]) ?? 0) : 1;
    return [start, count];
  };
  const [oldStart, oldCount] = read(parts.find((part) => part.startsWith("-")));
  const [newStart, newCount] = read(parts.find((part) => part.startsWith("+")));
  return { oldStart, oldCount, newStart, newCount };
}

// MARK: - Lines

/**
 * Splits on LF and drops the CR of a CRLF pair. The Swift parser also drops one
 * more CR that is left over at the end of a line, so a line that ended in
 * "\r\r\n" loses both.
 */
function splitPatchLines(patch: string): string[] {
  const segments = patch.split("\n");
  return segments.map((segment, index) => {
    let line = segment;
    if (index < segments.length - 1 && line.endsWith("\r")) line = line.slice(0, -1);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    return line;
  });
}

// MARK: - Paths

/**
 * `diff --git a/<path> b/<path>` is only unambiguous when both sides match,
 * which is the case for every non-rename. Renames carry `rename to`.
 */
function headerPath(rest: string): string | undefined {
  if (rest.startsWith('"')) {
    const tokens = quotedTokens(rest);
    if (tokens.length !== 2) return undefined;
    return stripPrefix(tokens[1] as string, "b/");
  }
  if (!rest.startsWith("a/") || rest.length < 5 || (rest.length - 5) % 2 !== 0) return undefined;
  const pathLength = (rest.length - 5) / 2;
  const first = rest.slice(2, 2 + pathLength);
  const second = rest.slice(rest.length - pathLength);
  if (!rest.slice(2 + pathLength).startsWith(" b/") || first !== second) return undefined;
  return first;
}

function markerPath(value: string, prefix: string): string | undefined {
  let text = value;
  // Git appends a tab to these lines when the name contains a space.
  if (text.endsWith("\t")) text = text.slice(0, -1);
  if (text === "/dev/null") return undefined;
  return stripPrefix(unquoteGitPath(text), prefix);
}

function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function modeValue(line: string, prefix: string): string | undefined {
  const mode = line.slice(prefix.length).replace(/^[\t \p{Zs}]+|[\t \p{Zs}]+$/gu, "");
  return mode === "" ? undefined : mode;
}

function quotedTokens(text: string): string[] {
  const tokens: string[] = [];
  let remainder = text;
  while (remainder.length > 0) {
    if (remainder.startsWith('"')) {
      const end = closingQuoteIndex(remainder);
      if (end < 0) return tokens;
      tokens.push(unquoteGitPath(remainder.slice(0, end + 1)));
      remainder = remainder.slice(end + 1).replace(/^ +/, "");
    } else {
      const token = /^[^ ]*/.exec(remainder)?.[0] ?? "";
      if (token.length === 0) break;
      tokens.push(token);
      remainder = remainder.slice(token.length).replace(/^ +/, "");
    }
  }
  return tokens;
}

function closingQuoteIndex(text: string): number {
  let escaped = false;
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index];
    if (escaped) escaped = false;
    else if (character === "\\") escaped = true;
    else if (character === '"') return index;
  }
  return -1;
}

const utf8Encoder = new TextEncoder();
// ignoreBOM keeps a leading U+FEFF in a name instead of dropping it.
const utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Decodes git's C-style quoting, including octal-escaped UTF-8 bytes. A value
 * that is not wrapped in double quotes comes back unchanged. Like the Swift
 * parser, only `\n \t \r \" \\` and octal are special; any other escaped
 * character stands for itself.
 */
export function unquoteGitPath(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const body = utf8Encoder.encode(value.slice(1, -1));
  const bytes: number[] = [];
  let index = 0;
  while (index < body.length) {
    const byte = body[index] as number;
    if (byte !== 0x5c || index + 1 >= body.length) {
      bytes.push(byte);
      index += 1;
      continue;
    }
    const next = body[index + 1] as number;
    if (next === 0x6e) {
      bytes.push(0x0a);
      index += 2;
    } else if (next === 0x74) {
      bytes.push(0x09);
      index += 2;
    } else if (next === 0x72) {
      bytes.push(0x0d);
      index += 2;
    } else if (next === 0x22 || next === 0x5c) {
      bytes.push(next);
      index += 2;
    } else if (next >= 0x30 && next <= 0x37) {
      let octal = 0;
      let consumed = 0;
      while (consumed < 3 && index + 1 + consumed < body.length) {
        const digit = body[index + 1 + consumed] as number;
        if (digit < 0x30 || digit > 0x37) break;
        octal = (octal * 8 + (digit - 0x30)) & 0xff;
        consumed += 1;
      }
      bytes.push(octal);
      index += 1 + consumed;
    } else {
      bytes.push(next);
      index += 2;
    }
  }
  return utf8Decoder.decode(Uint8Array.from(bytes));
}

// MARK: - Builders

class FileBuilder {
  oldPath: string | undefined;
  newPath: string | undefined;
  renamedPath: string | undefined;
  previousPath: string | undefined;
  status: RepositoryFileStatus = "modified";
  isBinary = false;
  oldMode: string | undefined;
  newMode: string | undefined;
  hunks: RepositoryHunk[] = [];

  constructor(private readonly headerPath: string | undefined) {}

  build(): RepositoryFileDiff | undefined {
    const path = this.renamedPath ?? this.newPath ?? this.oldPath ?? this.headerPath;
    if (path === undefined || path === "") return undefined;
    return buildFileDiff({
      path,
      previousPath: this.status === "renamed" ? this.previousPath : undefined,
      status: this.status,
      isBinary: this.isBinary,
      oldMode: this.oldMode,
      newMode: this.newMode,
      hunks: this.hunks,
    });
  }
}

class HunkBuilder {
  private readonly ranges: HunkRanges;
  private oldRemaining: number;
  private newRemaining: number;
  private readonly lines: string[] = [];

  constructor(private readonly header: string) {
    this.ranges = hunkRanges(header);
    this.oldRemaining = this.ranges.oldCount;
    this.newRemaining = this.ranges.newCount;
  }

  get expectsMoreLines(): boolean {
    return this.oldRemaining > 0 || this.newRemaining > 0;
  }

  /** Returns false when `line` is not hunk content. */
  consume(line: string): boolean {
    if (line === "") {
      // Some tools strip the single space of an empty context line.
      this.appendContext(" ");
      return true;
    }
    switch (line[0]) {
      case " ":
        this.appendContext(line);
        return true;
      case "+":
        if (this.newRemaining <= 0) return false;
        this.lines.push(line);
        this.newRemaining -= 1;
        return true;
      case "-":
        if (this.oldRemaining <= 0) return false;
        this.lines.push(line);
        this.oldRemaining -= 1;
        return true;
      case "\\":
        return true;
      default:
        return false;
    }
  }

  private appendContext(line: string): void {
    this.lines.push(line);
    this.oldRemaining = Math.max(0, this.oldRemaining - 1);
    this.newRemaining = Math.max(0, this.newRemaining - 1);
  }

  build(): RepositoryHunk {
    return { header: this.header, oldStart: this.ranges.oldStart, newStart: this.ranges.newStart, lines: this.lines };
  }
}
