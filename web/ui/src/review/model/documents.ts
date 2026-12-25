/**
 * The Host's repository answers (contracts/repository/README.md) as the models the window shows.
 * Port of Picky/HUD/Review/PickyReviewHostDocuments.swift.
 */
import type { RepositoryBranch, RepositoryCommit } from "@src/domain/repository/git-output";
import type { RepositoryDiffDocument, RepositoryFileDiff } from "@src/domain/repository/unified-diff";
import { fileDiff, hostHunk, reviewDiff } from "./diff";
import type { FileContent, FileDiff, FileListing, ReviewDiff, ReviewRepository, ReviewScope, Revision } from "./types";

export type { RepositoryBranch as ReviewBranch, RepositoryCommit as ReviewCommit };

/** The answers named after the fields of agentd/src/host/repository/repository-types.ts, which loads Node modules. */
export interface ProbeDocument extends ReviewRepository {
  kind: "probe";
}
export interface FilesDocument extends FileListing {
  kind: "files";
}
export interface FileDocument {
  kind: "file";
  state: "text" | "binary" | "missing" | "unreadable";
  lines?: readonly string[];
  isTruncated?: boolean;
}

type Shape = "text" | "number" | "flag" | readonly [Shape] | { readonly [field: string]: Shape };

/**
 * What an answer has to hold to be the document it should be: the fields without which PickyRepositoryProtocol.swift does not
 * decode one. A field with `?` may be absent.
 */
const DOCUMENTS: Readonly<Record<string, Shape>> = {
  probe: { root: "text", isGitRepository: "flag", "branchName?": "text", "baseRef?": "text", "baseCommit?": "text" },
  diff: {
    oldSideCommit: "text",
    files: [{
      path: "text", "previousPath?": "text", status: "text", isBinary: "flag", isTruncated: "flag", isUnreadable: "flag", "oldMode?": "text", "newMode?": "text",
      hunks: [{ header: "text", oldStart: "number", newStart: "number", lines: ["text"] }],
    }],
  },
  commits: { commits: [{ hash: "text", shortHash: "text", subject: "text", author: "text", date: "number", isInBase: "flag", filesChanged: "number", additions: "number", deletions: "number" }] },
  commitHashes: { hashes: ["text"] },
  branches: { branches: [{ name: "text", tipCommit: "text", committerDate: "number", "worktreePath?": "text" }] },
  workingTreeSummary: { filesChanged: "number", additions: "number", deletions: "number" },
  files: { paths: ["text"], isTruncated: "flag" },
  file: { state: "text", "lines?": ["text"], "isTruncated?": "flag" },
};
const FILE_STATUSES: ReadonlySet<string> = new Set(["added", "deleted", "modified", "renamed"] satisfies FileDiff["status"][]);
const FILE_STATES: ReadonlySet<string> = new Set(["text", "binary", "missing", "unreadable"] satisfies FileDocument["state"][]);

function fits(value: unknown, shape: Shape): boolean {
  if (shape === "text") return typeof value === "string";
  if (shape === "number") return Number.isInteger(value);
  if (shape === "flag") return typeof value === "boolean";
  if (Array.isArray(shape)) return Array.isArray(value) && value.every((item) => fits(item, shape[0] as Shape));
  if (typeof value !== "object" || value === null) return false;
  const fields = value as Record<string, unknown>;
  return Object.entries(shape).every(([name, inner]) => {
    if (!name.endsWith("?")) return fits(fields[name], inner);
    const field = fields[name.slice(0, -1)];
    return field === undefined || field === null || fits(field, inner);
  });
}

/** Whether an answer is the document its question asks for. One that is not is the Host's fault, not the folder's. */
export function isDocument(kind: string, document: unknown): boolean {
  const shape = DOCUMENTS[kind];
  if (shape === undefined || !fits(document, shape)) return false;
  if (kind === "diff") return (document as RepositoryDiffDocument).files.every(({ status }) => FILE_STATUSES.has(status));
  return kind !== "file" || FILE_STATES.has((document as FileDocument).state);
}

export function fileDiffFromDocument(document: RepositoryFileDiff): FileDiff {
  const { additions: _additions, deletions: _deletions, hunks, ...rest } = document;
  return fileDiff({ ...rest, hunks: hunks.map(hostHunk) });
}

/** `scope` is the one that was asked for: the document does not repeat it. */
export function diffFromDocument(document: RepositoryDiffDocument, scope: ReviewScope, locale?: string): ReviewDiff {
  return reviewDiff(scope, document.files.map(fileDiffFromDocument), document.oldSideCommit, locale);
}

export function contentFromDocument(document: FileDocument): FileContent {
  if (document.state !== "text") return { state: document.state };
  return { state: "text", lines: document.lines ?? [], isTruncated: document.isTruncated ?? false };
}

export function repositoryFromDocument({ kind: _kind, ...repository }: ProbeDocument): ReviewRepository {
  return repository;
}

/** How a query names a version: a commit, or nothing for the working tree. */
export function wireRevision(revision: Revision): { kind: "commit"; hash: string } | undefined {
  return revision === "workingTree" ? undefined : { kind: "commit", hash: revision.commit };
}

/** Which sentence a failed question shows (`PickyReviewStore.message(for:)`); internal names never reach the reader. */
export type LoadFailure = "notGitRepository" | "noBranchBase" | "resultTooLarge" | "folderMissing" | "gitFailed" | "hostUnavailable" | "unreadableAnswer";

export function loadFailure(code: string): LoadFailure {
  return code === "notGitRepository" || code === "noBranchBase" || code === "resultTooLarge" || code === "folderMissing" ? code : "gitFailed";
}
