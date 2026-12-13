import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { PickyArtifact } from "../protocol.js";

export const FILE_ARTIFACT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "png",
  "jpg",
  "jpeg",
  "svg",
  "gif",
  "webp",
  "pdf",
  "html",
  "htm",
  "xlsx",
  "xls",
  "pptx",
  "docx",
  "txt",
]);

export const FILE_ARTIFACT_EXCLUDED_DIRECTORIES = new Set(["node_modules", "build", "dist", "out"]);

const TEMPORARY_DIRECTORY_SEGMENTS = new Set(["tmp", "temp"]);

/** Handoff briefs and reports are written to temporary directories but stay user-facing work. */
const TEMPORARY_ARTIFACT_EXTENSIONS = new Set(["md", "markdown"]);

export interface FileArtifactFromWriteInput {
  filePath?: string;
  fileExistedBefore?: boolean;
  now: string;
  existingUpdatedAt?: string;
}

export function fileArtifactFromWrite({ filePath, fileExistedBefore: _fileExistedBefore, now, existingUpdatedAt }: FileArtifactFromWriteInput): PickyArtifact | undefined {
  if (!filePath || !isFileArtifactPath(filePath)) return undefined;
  return fileArtifact(filePath, strictlyMonotonicUpdatedAt(now, existingUpdatedAt));
}

/** Keeps an existing artifact visibly new even when Date.now repeats or moves backward. */
export function strictlyMonotonicUpdatedAt(candidate: string, existing?: string): string {
  if (!existing) return candidate;
  const candidateMillis = Date.parse(candidate);
  const existingMillis = Date.parse(existing);
  if (!Number.isFinite(candidateMillis) || !Number.isFinite(existingMillis) || candidateMillis > existingMillis) return candidate;
  return new Date(existingMillis + 1).toISOString();
}

export function isFileArtifactPath(path: string, temporaryDirectories: readonly string[] = systemTemporaryDirectoryAliases()): boolean {
  const normalizedPath = resolve(path);
  const extension = extname(normalizedPath).slice(1).toLowerCase();
  if (!FILE_ARTIFACT_EXTENSIONS.has(extension)) return false;
  const segments = normalizedPath.split(sep).filter(Boolean);
  if (segments.some((segment) => segment.startsWith("."))) return false;
  if (segments.some((segment) => FILE_ARTIFACT_EXCLUDED_DIRECTORIES.has(segment))) return false;
  if (TEMPORARY_ARTIFACT_EXTENSIONS.has(extension)) return true;
  if (segments.some((segment) => TEMPORARY_DIRECTORY_SEGMENTS.has(segment))) return false;
  return !temporaryDirectories.some((directory) => isWithinDirectory(normalizedPath, directory));
}

/** Reporting an existing file makes it reachable from paired devices. Check both the requested location
 * and the real target, so a link cannot turn an unrelated file into a deliverable. */
export async function canReportArtifact(path: string, cwd?: string): Promise<boolean> {
  if (!isAbsolute(path) || path !== resolve(path) || path.includes("\0") || !isFileArtifactPath(path)) return false;
  const home = homedir();
  // A Pickle opened at home or / should not implicitly make the whole tree available.
  const roots = ["Documents", "Downloads", "Desktop"].map((name) => join(home, name));
  if (cwd && isAbsolute(cwd) && resolve(cwd) !== home) roots.push(resolve(cwd));
  const root = roots.find((candidate) => isWithinDirectory(path, candidate));
  if (!root) return false;
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.nlink !== 1 || !(await lstat(root)).isDirectory()) return false;
    const target = await realpath(path);
    const base = await realpath(root);
    // Allow macOS /var -> /private/var and Unicode normalization, not nested links.
    const expected = join(base, path.slice(root.length));
    return base !== dirname(base) && base !== home && isWithinDirectory(target, base)
      && target.normalize() === expected.normalize() && isFileArtifactPath(target);
  } catch {
    return false;
  }
}

function systemTemporaryDirectoryAliases(): string[] {
  const aliases = new Set<string>();
  for (const directory of [tmpdir(), ...lexicalTemporaryAliases(tmpdir())]) {
    aliases.add(resolve(directory));
    const canonical = safeRealpath(directory);
    if (canonical) aliases.add(resolve(canonical));
  }
  return [...aliases];
}

function lexicalTemporaryAliases(directory: string): string[] {
  if (directory === "/var" || directory.startsWith("/var/")) return [`/private${directory}`];
  if (directory === "/private/var" || directory.startsWith("/private/var/")) return [directory.slice("/private".length)];
  return [];
}

function safeRealpath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function isWithinDirectory(path: string, directory: string): boolean {
  const normalizedDirectory = resolve(directory);
  return path === normalizedDirectory || path.startsWith(`${normalizedDirectory}${sep}`);
}

function fileArtifact(path: string, updatedAt: string): PickyArtifact {
  return {
    id: `file-${hashPath(path)}`,
    kind: "file",
    title: basename(path),
    path,
    updatedAt,
  };
}

function hashPath(path: string): string {
  return createHash("sha1").update(path).digest("hex").slice(0, 12);
}
