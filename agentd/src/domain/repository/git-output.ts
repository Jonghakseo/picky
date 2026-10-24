// Parsers for the plain-text output of the git commands the Mac's git chip and
// review window ran (Picky/Sessions/PickyGitRepositoryStatus.swift and
// Picky/HUD/Review/PickyReviewGitService.swift, whose git code step 3a-3c deleted). Dates are Unix seconds.

/** Git's well-known empty tree, the old side before the first commit. */
export const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface NumstatTotals {
  insertions: number;
  deletions: number;
}

export interface NumstatFileTotals {
  files: number;
  additions: number;
  deletions: number;
}

export interface AheadBehind {
  ahead: number;
  behind: number;
}

export interface RepositoryCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: number;
  /** Already part of the branch base, so not new on this branch. */
  isInBase: boolean;
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface RepositoryBranch {
  name: string;
  tipCommit: string;
  committerDate: number;
  /** The worktree that has the branch checked out, if any. */
  worktreePath?: string;
}

/** The `git log` format that `parseCommitLog` reads. */
export const COMMIT_LOG_FORMAT = "%x00%H%x1f%h%x1f%an%x1f%at%x1f%s";
/** The `git for-each-ref` format that `parseBranchRecords` reads. */
export const BRANCH_RECORD_FORMAT = "%(refname:short)%1f%(objectname)%1f%(committerdate:unix)%1f%(worktreepath)";

/**
 * Integer text as Swift's `Int(String)` reads it: optional sign, ASCII digits,
 * nothing else.
 */
export function parseInteger(text: string | undefined): number | undefined {
  if (text === undefined || !/^[+-]?\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

// Swift's Character.isNewline: LF, CR, CRLF, VT, FF, NEL, LS, PS.
const NEWLINE = /\r\n|[\n\r\u000B\u000C\u0085\u2028\u2029]/;

function nonEmptyLines(output: string): string[] {
  return output.split(NEWLINE).filter((line) => line !== "");
}

/** Splits at most `maxSplits` times, keeping empty pieces; the last piece keeps the rest. */
function splitLimited(text: string, separator: string, maxSplits: number): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (pieces.length < maxSplits) {
    const at = text.indexOf(separator, start);
    if (at < 0) break;
    pieces.push(text.slice(start, at));
    start = at + separator.length;
  }
  pieces.push(text.slice(start));
  return pieces;
}

/**
 * `git diff --numstat` totals for the chip. A row whose counts are not numbers
 * (a binary file prints `-`) is skipped.
 */
export function parseNumstatTotals(output: string): NumstatTotals {
  const totals = { insertions: 0, deletions: 0 };
  for (const line of nonEmptyLines(output)) {
    const fields = line.split("\t");
    if (fields.length < 2) continue;
    const insertions = parseInteger(fields[0]);
    const deletions = parseInteger(fields[1]);
    if (insertions === undefined || deletions === undefined) continue;
    totals.insertions += insertions;
    totals.deletions += deletions;
  }
  return totals;
}

/**
 * `git diff --numstat` lines, `added<TAB>deleted<TAB>path`, for the review
 * window's summary and commit rows. A binary file is `-<TAB>-<TAB>path`: it
 * counts as a changed file with no lines.
 */
export function parseNumstatWithFiles(output: string): NumstatFileTotals {
  const result = { files: 0, additions: 0, deletions: 0 };
  for (const line of nonEmptyLines(output)) {
    const fields = splitLimited(line, "\t", 2);
    if (fields.length !== 3) continue;
    result.files += 1;
    result.additions += parseInteger(fields[0]) ?? 0;
    result.deletions += parseInteger(fields[1]) ?? 0;
  }
  return result;
}

/** `git rev-list --left-right --count @{upstream}...HEAD` prints behind first. */
export function parseAheadBehind(output: string): AheadBehind {
  const fields = output.split(/[ \t\n\r]/).filter((field) => field !== "");
  const behind = parseInteger(fields[0]);
  const ahead = parseInteger(fields[1]);
  if (fields.length < 2 || behind === undefined || ahead === undefined) return { ahead: 0, behind: 0 };
  return { ahead, behind };
}

/** Paths from a `-z` listing. */
export function parseNullSeparatedPaths(output: string): string[] {
  return output.split("\0").filter((path) => path !== "");
}

/** One hash per line, as `git rev-list` prints them. */
export function parseHashLines(output: string): string[] {
  return output.split("\n").filter((line) => line !== "");
}

export function isObjectHash(text: string): boolean {
  return (text.length === 40 || text.length === 64) && /^[0-9a-fA-F\uFF10-\uFF19\uFF21-\uFF26\uFF41-\uFF46]+$/.test(text);
}

/**
 * The records of `git log --numstat --format=COMMIT_LOG_FORMAT`. Each record
 * starts with a NUL, which no subject or name can contain; a record that does
 * not have five fields or a hash is dropped. `newOnBranch` holds the hashes
 * the base does not have: a commit outside it is marked `isInBase`. Without it
 * nothing is marked.
 */
export function parseCommitLog(raw: string, newOnBranch?: ReadonlySet<string>): RepositoryCommit[] {
  const commits: RepositoryCommit[] = [];
  for (const record of raw.split("\0")) {
    if (record === "") continue;
    const lines = record.split("\n").filter((line) => line !== "");
    const header = lines[0];
    if (header === undefined) continue;
    const fields = splitLimited(header, "\u001f", 4);
    const hash = fields[0] as string;
    if (fields.length !== 5 || !isObjectHash(hash)) continue;
    const stat = parseNumstatWithFiles(lines.slice(1).join("\n"));
    commits.push({
      hash,
      shortHash: fields[1] as string,
      subject: fields[4] as string,
      author: fields[2] as string,
      date: parseInteger(fields[3]) ?? 0,
      isInBase: newOnBranch ? !newOnBranch.has(hash) : false,
      filesChanged: stat.files,
      additions: stat.additions,
      deletions: stat.deletions,
    });
  }
  return commits;
}

/** The records of `git for-each-ref --format=BRANCH_RECORD_FORMAT refs/heads`, in git's order. */
export function parseBranchRecords(raw: string): RepositoryBranch[] {
  const branches: RepositoryBranch[] = [];
  for (const line of raw.split("\n")) {
    if (line === "") continue;
    const fields = splitLimited(line, "\u001f", 3);
    const name = fields[0] as string;
    if (fields.length < 3 || name === "") continue;
    const worktree = fields.length > 3 ? (fields[3] as string) : "";
    branches.push({
      name,
      tipCommit: fields[1] as string,
      committerDate: parseInteger(fields[2]) ?? 0,
      ...(worktree === "" ? {} : { worktreePath: worktree }),
    });
  }
  return branches;
}
