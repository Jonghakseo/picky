/**
 * Whether a refresh would show something else. The page asks every 10 seconds while the window is in front, and only marks
 * the refresh button: rows never move by themselves. Ports `PickyReviewChangeCheck` (PickyReviewStoreSupport.swift) and the
 * fingerprint memory of PickyReviewHostLoader.swift. The reads are the page's.
 */
import type { ReviewCommit } from "./documents";
import { revisionKey, scopeKey, scopeRevision, type FileContent, type FileListing, type ReviewDiff, type ReviewRepository, type ReviewScope, type Revision } from "./types";

export const CHANGE_CHECK_MS = 10_000;

export interface ShownContent {
  readonly repository: ReviewRepository;
  readonly scope: ReviewScope;
  readonly filesRevision: Revision;
  /** Another branch the timeline shows. */
  readonly viewedBranch?: string;
  /** Absent while another scope's diff is still on screen. */
  readonly diff?: ReviewDiff;
  readonly commits?: readonly ReviewCommit[];
  /** Only while the Files viewer shows them. */
  readonly listing?: FileListing;
  readonly openFile?: { readonly path: string; readonly content: FileContent };
}

/**
 * The questions of one check. `probe` answers undefined for a folder that is gone. A read that throws failed, which says
 * nothing about the folder: no change.
 */
export interface ChangeReads {
  probe(): Promise<ReviewRepository | undefined>;
  commitHashes(branch: string | undefined): Promise<readonly string[]>;
  diffChanged(shown: ReviewDiff): Promise<boolean>;
  listingChanged(shown: FileListing, revision: Revision): Promise<boolean>;
  fileChanged(shown: { path: string; content: FileContent }, revision: Revision): Promise<boolean>;
}

const REPOSITORY_FIELDS = ["root", "isGitRepository", "branchName", "baseRef", "baseCommit"] as const;

export async function hasChanges(shown: ShownContent, reads: ChangeReads): Promise<boolean> {
  const quietly = async (read: Promise<boolean>): Promise<boolean> => read.catch(() => false);
  let repository: ReviewRepository | undefined;
  try {
    repository = await reads.probe();
  } catch {
    return false;
  }
  if (!repository || REPOSITORY_FIELDS.some((field) => repository[field] !== shown.repository[field])) return true;
  if (repository.isGitRepository) {
    // What a commit changed is fixed; new or rewritten history is not.
    const { commits, diff } = shown;
    if (commits && await quietly(reads.commitHashes(shown.viewedBranch).then((hashes) => hashes.length !== commits.length || hashes.some((hash, index) => hash !== commits[index]!.hash)))) return true;
    if (diff && scopeRevision(shown.scope) === "workingTree" && await quietly(reads.diffChanged(diff))) return true;
  }
  if (shown.listing && await quietly(reads.listingChanged(shown.listing, shown.filesRevision))) return true;
  return shown.openFile !== undefined && quietly(reads.fileChanged(shown.openFile, shown.filesRevision));
}

type AnswerKind = "diff" | "listing" | "file";

/**
 * The fingerprint of the latest full answer of each kind, with the value built from it. A fingerprint is trusted only for the
 * very value on screen; for anything else the page reads the whole answer and compares.
 */
export class AnswerMemory {
  private readonly latest = new Map<AnswerKind, { question: string; fingerprint: string; value: object }>();

  remember(kind: AnswerKind, question: string, fingerprint: string, value: object): void {
    this.latest.set(kind, { question, fingerprint, value });
  }

  fingerprint(kind: AnswerKind, question: string, shown: object): string | undefined {
    const known = this.latest.get(kind);
    return known?.question === question && known.value === shown ? known.fingerprint : undefined;
  }

  /** The window closed: the next check reads in full. */
  clear(): void {
    this.latest.clear();
  }
}

export const diffQuestion = (root: string, scope: ReviewScope): string => `${root}\n${scopeKey(scope)}`;
export const listingQuestion = (root: string, revision: Revision): string => `${root}\n${revisionKey(revision)}`;
export const fileQuestion = (root: string, path: string, revision: Revision): string => `${root}\n${revisionKey(revision)}\n${path}`;
