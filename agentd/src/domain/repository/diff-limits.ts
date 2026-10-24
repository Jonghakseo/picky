// Cuts a diff document down for a client that can only take a small answer, the phone. The Mac
// reads whole diffs and sends no limits. Pure data in, pure data out: the service gathers the
// whole answer first (its own 64 MiB cap still applies) and this trims what it hands back.

import type { RepositoryFileDiff, RepositoryHunk } from "./unified-diff.js";

export interface RepositoryDiffLimits {
  /** A file whose hunk text passes this keeps its first whole lines up to it and is marked `isTruncated`. */
  maxFileBytes: number;
  /** Once the kept files' hunk text passes this, no more files are added. */
  maxTotalBytes: number;
  /** No more files than this are added. */
  maxFiles: number;
}

export interface LimitedFiles {
  files: RepositoryFileDiff[];
  /** True when a file was left out because of `maxTotalBytes` or `maxFiles`. */
  filesTruncated: boolean;
}

/**
 * Applies the limits in file order. A file's size is its hunk text: each header and each line,
 * with its marker, counts its UTF-8 bytes plus one for the newline. A file over `maxFileBytes`
 * keeps whole lines (a hunk header that does not fit takes its hunk with it); its `additions` and
 * `deletions` still describe the whole change. The file that carries the running total past
 * `maxTotalBytes` is kept, so the total can end up to one file over; later files are left out.
 */
export function applyDiffLimits(files: readonly RepositoryFileDiff[], limits: RepositoryDiffLimits): LimitedFiles {
  const kept: RepositoryFileDiff[] = [];
  let total = 0;
  for (const file of files) {
    if (kept.length >= limits.maxFiles || total > limits.maxTotalBytes) return { files: kept, filesTruncated: true };
    const limited = limitFile(file, limits.maxFileBytes);
    total += hunkTextBytes(limited.hunks);
    kept.push(limited);
  }
  return { files: kept, filesTruncated: false };
}

function limitFile(file: RepositoryFileDiff, maxFileBytes: number): RepositoryFileDiff {
  if (hunkTextBytes(file.hunks) <= maxFileBytes) return file;
  const hunks: RepositoryHunk[] = [];
  let used = 0;
  for (const hunk of file.hunks) {
    used += lineBytes(hunk.header);
    if (used > maxFileBytes) break;
    const lines: string[] = [];
    for (const line of hunk.lines) {
      used += lineBytes(line);
      if (used > maxFileBytes) break;
      lines.push(line);
    }
    hunks.push({ ...hunk, lines });
    if (lines.length < hunk.lines.length) break;
  }
  return { ...file, isTruncated: true, hunks };
}

function hunkTextBytes(hunks: readonly RepositoryHunk[]): number {
  return hunks.reduce((total, hunk) => total + lineBytes(hunk.header) + hunk.lines.reduce((sum, line) => sum + lineBytes(line), 0), 0);
}

function lineBytes(line: string): number {
  return Buffer.byteLength(line) + 1;
}
