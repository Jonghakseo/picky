/**
 * A word a newer Host adds to a pull request reads as the nearest thing this build knows, so one of them cannot take the whole picture
 * with it (`PickyGithubLossyEnum`, Picky/Protocol/PickyGithubPullRequestProtocol.swift). Everything else passes as it came.
 */
import type { GithubPullRequestDetail, GithubSession } from "../page/protocol";

type PullRequest = GithubSession["pullRequests"][number];

const known = <T extends string>(words: readonly T[], otherwise: T) => (value: unknown): T => (words.includes(value as T) ? (value as T) : otherwise);

const state = known<PullRequest["state"]>(["open", "closed", "merged"], "open");
const decision = known<PullRequest["reviewDecision"]>(["approved", "changesRequested", "reviewRequired", "none"], "none");
const verdict = known<PullRequest["reviewers"][number]["verdict"]>(["approved", "changesRequested", "commented", "dismissed"], "commented");
const ci = known<PullRequest["ci"]["state"]>(["passing", "failing", "running", "none"], "none");
const mergeState = known<PullRequest["mergeStateStatus"]>(["BEHIND", "BLOCKED", "CLEAN", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE"], "UNKNOWN");
const origin = known<PullRequest["origin"]>(["auto", "manual"], "auto");
const activityKind = known<NonNullable<PullRequest["activity"]>["kind"]>(["review", "comment", "ci", "conflict", "approval", "ciPassed"], "comment");
const handling = known<NonNullable<PullRequest["activity"]>["handling"]>(["none", "asking", "acting", "handed"], "none");
const jobState = known<GithubPullRequestDetail["ciJobs"][number]["state"]>(["failing", "running"], "running");
const NO_COUNTS = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 };

export function knownPullRequest(pull: PullRequest): PullRequest {
  const { activity } = pull;
  return {
    ...pull,
    state: state(pull.state), reviewDecision: decision(pull.reviewDecision), mergeStateStatus: mergeState(pull.mergeStateStatus), origin: origin(pull.origin),
    reviewers: pull.reviewers.map((reviewer) => ({ ...reviewer, verdict: verdict(reviewer.verdict) })), ci: { ...pull.ci, state: ci(pull.ci.state) },
    activity: activity && { ...activity, kind: activityKind(activity.kind), handling: handling(activity.handling), counts: { ...NO_COUNTS, ...activity.counts } },
  };
}

export const knownJobs = (jobs: GithubPullRequestDetail["ciJobs"]): GithubPullRequestDetail["ciJobs"] => jobs.map((job) => ({ ...job, state: jobState(job.state) }));
