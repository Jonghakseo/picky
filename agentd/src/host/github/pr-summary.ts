import type { StoredActivity, FollowedPrRecord } from "./follow-store.js";
import type { GithubActivity, GithubFollowedPullRequest, GithubFollowedPullRequestsEvent, GithubPullRequestDetailEvent, GithubPullRequestSummary } from "./protocol.js";
import { DETAIL_THREAD_LIMIT } from "./pr-status-query.js";
import type { PullRequestDetail, PullRequestStatus } from "./pr-types.js";

/** What the popover's detail request answers, without the envelope. */
export type DetailReply = Omit<GithubPullRequestDetailEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;
/** What `githubFollowedPullRequests` answers, without the envelope. */
export type FollowedReply = Omit<GithubFollowedPullRequestsEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;

/** The response style a hand-off of the PR uses, already resolved (a deleted or never chosen style is the default). */
export interface SummaryStyle {
  id: string;
  name: string;
}

/** The summary the clients draw: the last status read of the PR joined with what the Host keeps about following it. */
export function buildSummary(record: FollowedPrRecord, style: SummaryStyle, status: PullRequestStatus, checkedAtMs: number, watching: boolean, unreadable = false): GithubPullRequestSummary {
  return {
    repo: status.repo,
    number: status.number,
    title: status.title,
    url: status.url,
    state: status.state,
    isDraft: status.isDraft,
    headRef: status.headRef,
    baseRef: status.baseRef,
    headSha: status.headSha,
    reviewDecision: status.reviewDecision,
    reviewers: status.reviewers,
    requestedReviewers: status.requestedReviewers,
    threads: status.threads,
    ci: status.ci,
    mergeStateStatus: status.mergeStateStatus,
    autoMerge: status.autoMerge,
    repository: {
      mergeMethods: status.repository.mergeMethods,
      defaultMergeMethod: status.repository.defaultMergeMethod,
      deleteBranchOnMerge: status.repository.deleteBranchOnMerge,
      autoMergeAllowed: status.repository.autoMergeAllowed,
    },
    viewerCanWrite: status.repository.viewerCanWrite,
    origin: record.origin,
    autoManage: record.autoManage,
    responseStyleId: style.id,
    responseStyleName: style.name,
    ...(record.note === undefined ? {} : { note: record.note }),
    autoManagePaused: record.autoManagePaused,
    ...(record.followUntilMs === undefined ? {} : { followUntil: new Date(record.followUntilMs).toISOString() }),
    // What an account that cannot see the PR last read of it is old news: no new-activity mark on it.
    activity: watching && !unreadable && record.activity ? activityOf(record.activity) : null,
    checkedAt: new Date(checkedAtMs).toISOString(),
    ...(unreadable ? { unreadable: true } : {}),
  };
}

/**
 * A followed PR as `picky pr-auto-manage` shows it: the auto-management settings, and the title and address the last read kept
 * (the record keeps them, so this needs no read and holds after a restart).
 */
export function buildFollowedPullRequest(record: FollowedPrRecord, style: SummaryStyle): GithubFollowedPullRequest {
  return {
    repo: record.repo,
    number: record.number,
    url: record.lastUrl ?? `https://github.com/${record.repo}/pull/${record.number}`,
    ...(record.lastTitle ? { title: record.lastTitle } : {}),
    state: record.state,
    autoManage: record.autoManage,
    autoManagePaused: record.autoManagePaused,
    responseStyleId: style.id,
    responseStyleName: style.name,
    ...(record.note === undefined ? {} : { note: record.note }),
  };
}

/** The answer to an opened popover: at most `DETAIL_THREAD_LIMIT` threads, and the CI jobs that fail or run. */
export function detailReply(sessionId: string, detail: PullRequestDetail, nowMs: number): DetailReply {
  const listed = detail.threads.slice(0, DETAIL_THREAD_LIMIT);
  return {
    sessionId,
    repo: detail.repo,
    number: detail.number,
    threads: listed,
    unresolvedTotal: detail.unresolvedTotal,
    threadsTotal: detail.threadsTotal,
    moreThreads: Math.max(detail.unresolvedTotal - listed.length, 0),
    ciJobs: detail.ciJobs.flatMap((job) => (job.state === "passed" ? [] : [{ name: job.name, state: job.state, ...(job.url ? { url: job.url } : {}) }])),
    passedCount: detail.passedCount,
    checkedAt: new Date(nowMs).toISOString(),
  };
}

function activityOf(activity: StoredActivity): GithubActivity {
  const { counts } = activity;
  // A review matters most, then a CI failure, then a conflict, then a comment, then an approval, then a full CI pass.
  const kind =
    counts.reviews > 0
      ? "review"
      : counts.ciFailures > 0
        ? "ci"
        : counts.conflicts > 0
          ? "conflict"
          : counts.comments > 0
            ? "comment"
            : counts.approvals > 0
              ? "approval"
              : counts.ciPasses > 0
                ? "ciPassed"
                : "comment";
  const actor = kind === "approval" ? activity.approvers?.at(-1) : activity.actors.at(-1);
  return {
    kind,
    ...(actor === undefined ? {} : { actor }),
    counts,
    ...(activity.approvers === undefined || activity.approvers.length === 0 ? {} : { approvers: activity.approvers }),
    ...(activity.failingJob === undefined ? {} : { failingJob: activity.failingJob }),
    ...(activity.ciAttempts === undefined ? {} : { ciAttempts: activity.ciAttempts }),
    at: new Date(activity.atMs).toISOString(),
    handling: activity.handling,
    ...(activity.handling === "handed" && activity.handedStyleName !== undefined ? { styleName: activity.handedStyleName } : {}),
  };
}

/**
 * A PR this account cannot see, with nothing read of it in this run (the Host restarted): drawn from what the follow record kept,
 * so its Hub row and popover say "볼 수 없어요" instead of vanishing. Everything GitHub would have said is left empty.
 */
export function buildUnreadableSummary(record: FollowedPrRecord, style: SummaryStyle, checkedAtMs: number): GithubPullRequestSummary {
  return {
    repo: record.repo,
    number: record.number,
    title: record.lastTitle ?? "",
    url: record.lastUrl ?? `https://github.com/${record.repo}/pull/${record.number}`,
    state: record.state,
    isDraft: false,
    headRef: "",
    baseRef: "",
    headSha: "",
    reviewDecision: "none",
    reviewers: [],
    requestedReviewers: [],
    threads: { unresolved: 0, total: 0 },
    ci: { state: "none", total: 0, passed: 0, failing: 0, running: 0 },
    mergeStateStatus: "UNKNOWN",
    autoMerge: null,
    repository: { mergeMethods: [], defaultMergeMethod: "merge", deleteBranchOnMerge: false, autoMergeAllowed: false },
    viewerCanWrite: false,
    origin: record.origin,
    autoManage: record.autoManage,
    responseStyleId: style.id,
    responseStyleName: style.name,
    ...(record.note === undefined ? {} : { note: record.note }),
    autoManagePaused: record.autoManagePaused,
    ...(record.followUntilMs === undefined ? {} : { followUntil: new Date(record.followUntilMs).toISOString() }),
    activity: null,
    checkedAt: new Date(checkedAtMs).toISOString(),
    unreadable: true,
  };
}
