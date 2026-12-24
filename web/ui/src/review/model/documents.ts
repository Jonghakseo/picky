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
export type LoadFailure = "notGitRepository" | "noBranchBase" | "resultTooLarge" | "folderMissing" | "gitFailed" | "hostUnavailable";

export function loadFailure(code: string): LoadFailure {
  return code === "notGitRepository" || code === "noBranchBase" || code === "resultTooLarge" || code === "folderMissing" ? code : "gitFailed";
}
