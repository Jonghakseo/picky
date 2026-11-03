/**
 * What the Host knows about one pull request it follows (docs/github-connector-plan.md 5 and 11.3). Plain data, no behavior: the
 * query module reads it from GraphQL, the policies decide on it, the service keeps it and sends it to the clients.
 */

export interface PrRef {
  /** `owner/name`, as GitHub spells it. Two refs name one repository when their lower-case forms are equal. */
  repo: string;
  number: number;
}

export function prKey(ref: PrRef): string {
  return `${ref.repo.toLowerCase()}#${ref.number}`;
}

export type PrState = "open" | "closed" | "merged";
export type ReviewDecision = "approved" | "changesRequested" | "reviewRequired" | "none";
export type ReviewerVerdict = "approved" | "changesRequested" | "commented" | "dismissed";
export type MergeMethod = "merge" | "squash" | "rebase";
export const MERGE_METHODS: readonly MergeMethod[] = ["merge", "squash", "rebase"];

/** `mergeStateStatus` as GitHub names it; a value this list does not know is read as `UNKNOWN`. */
export const MERGE_STATE_STATUSES = ["BEHIND", "BLOCKED", "CLEAN", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE"] as const;
export type MergeStateStatus = (typeof MERGE_STATE_STATUSES)[number];

export interface Reviewer {
  login: string;
  verdict: ReviewerVerdict;
  /** The review was written on a commit that is not the head now. */
  reviewedBeforeHead: boolean;
  /** A GitHub App or bot account (Copilot, a code-review app): listed, but not someone whose approval is expected. */
  isBot: boolean;
}

export type CiState = "passing" | "failing" | "running" | "none";

export interface CiJob {
  name: string;
  state: "passed" | "failing" | "running";
  url?: string;
}

export interface CiSummary {
  state: CiState;
  total: number;
  passed: number;
  failing: number;
  running: number;
}

export interface Actor {
  login: string;
  /** A GitHub App or a `[bot]` account: shown, never handed to a Pickle. */
  isBot: boolean;
}

/** A review or a conversation comment that arrived lately, with the time the cursor compares. */
export interface RecentEvent {
  /** Unique across reviews and comments: `review:<databaseId>` or `comment:<databaseId>`. */
  id: string;
  kind: "review" | "comment";
  author: Actor;
  atMs: number;
  /** Reviews only. An approval is shown but never handed over. */
  verdict?: ReviewerVerdict;
}

export interface RepositoryFacts {
  mergeMethods: MergeMethod[];
  defaultMergeMethod: MergeMethod;
  deleteBranchOnMerge: boolean;
  autoMergeAllowed: boolean;
  /** False only when GitHub said the viewer cannot write. Unknown counts as true: `gh` then refuses with its own words. */
  viewerCanWrite: boolean;
}

export interface PullRequestStatus extends PrRef {
  title: string;
  url: string;
  state: PrState;
  isDraft: boolean;
  headRef: string;
  baseRef: string;
  /** The head branch lives in another repository (a fork), or GitHub did not say. */
  isCrossRepository: boolean;
  headSha: string;
  /** Who opened the PR, when GitHub says. Their own comments are never news to a Pickle that pushes as them. */
  authorLogin?: string;
  reviewDecision: ReviewDecision;
  mergeStateStatus: MergeStateStatus;
  autoMerge: { enabledBy: string } | null;
  reviewers: Reviewer[];
  requestedReviewers: string[];
  threads: { unresolved: number; total: number };
  ci: CiSummary;
  /** The jobs that fail or run, and the first ones that pass, from the last commit's rollup (at most 50 of them). */
  ciJobs: CiJob[];
  recent: RecentEvent[];
  repository: RepositoryFacts;
}

export interface ThreadDetail {
  path?: string;
  line?: number;
  author: string;
  /** The first line of the first comment, cut short. */
  preview: string;
  replyCount: number;
  url?: string;
  isOutdated: boolean;
}

export interface PullRequestDetail extends PrRef {
  threads: ThreadDetail[];
  /** Unresolved threads, and all threads, as the batch read counted them. */
  unresolvedTotal: number;
  threadsTotal: number;
  ciJobs: CiJob[];
  passedCount: number;
}
