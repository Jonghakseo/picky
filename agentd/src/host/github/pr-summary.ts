import type { StoredActivity, FollowedPrRecord } from "./follow-store.js";
import type { GithubActivity, GithubPullRequestSummary } from "./protocol.js";
import type { PullRequestStatus } from "./pr-types.js";

/** The summary the clients draw: the last status read of the PR joined with what the Host keeps about following it. */
export function buildSummary(record: FollowedPrRecord, status: PullRequestStatus, checkedAtMs: number, watching: boolean, unreadable = false): GithubPullRequestSummary {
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
    responseMode: record.responseMode,
    autoManagePaused: record.autoManagePaused,
    ...(record.followUntilMs === undefined ? {} : { followUntil: new Date(record.followUntilMs).toISOString() }),
    // What an account that cannot see the PR last read of it is old news: no new-activity mark on it.
    activity: watching && !unreadable && record.activity ? activityOf(record.activity) : null,
    checkedAt: new Date(checkedAtMs).toISOString(),
    ...(unreadable ? { unreadable: true } : {}),
  };
}

function activityOf(activity: StoredActivity): GithubActivity {
  const { counts } = activity;
  const actor = activity.actors.at(-1);
  // A review matters most, then a CI failure, then a comment.
  const kind = counts.reviews > 0 ? "review" : counts.ciFailures > 0 ? "ci" : "comment";
  return {
    kind,
    ...(actor === undefined ? {} : { actor }),
    counts,
    ...(activity.failingJob === undefined ? {} : { failingJob: activity.failingJob }),
    ...(activity.ciAttempts === undefined ? {} : { ciAttempts: activity.ciAttempts }),
    at: new Date(activity.atMs).toISOString(),
    handling: activity.handling,
  };
}
