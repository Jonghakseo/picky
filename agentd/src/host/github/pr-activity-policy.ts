import { ACTIVITY_COUNT_KEYS, type ActivityCounts, type FollowedPrRecord, type HandlingState, type StoredActivity } from "./follow-store.js";
import type { MergeStateStatus, PullRequestStatus, RecentEvent } from "./pr-types.js";

/**
 * What counts as new on a followed PR, when it is handed to a Pickle, and when the guards stop it (docs/github-connector-plan.md
 * 5.3 and 5.4). Pure: the record and the PR's latest status go in, the next record comes out, and the clock is an argument.
 */

/** Events that arrive within this long of the first one go into one hand-off. */
export const BATCH_WINDOW_MS = 2 * 60_000;
/** The same CI job failing on this many heads in a row stops the hand-offs and is told to the user. */
export const SAME_JOB_FAILURE_LIMIT = 5;
export const HANDOFF_LIMIT_PER_DAY = 30;
const DAY_MS = 24 * 3_600_000;
/** After a merge or a close, human comments are still taken for this long. */
export const CLOSED_FOLLOW_MS = 14 * DAY_MS;

export const NO_COUNTS: ActivityCounts = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0, conflicts: 0 };

/**
 * Merge states that say the head does not conflict with the base branch. `UNKNOWN` (GitHub has not worked it out yet) and `DRAFT`
 * (which hides the conflict) say nothing either way.
 */
const NOT_CONFLICTING: ReadonlySet<MergeStateStatus> = new Set(["BEHIND", "BLOCKED", "CLEAN", "HAS_HOOKS", "UNSTABLE"]);

/** Whether a Pickle is busy (working, queued, or waiting for an answer). */
export interface PickleRunInfo {
  running: boolean;
}

export interface ActivityContext {
  nowMs: number;
  /** The account the watch reads as. Pickles write as it, so what it wrote is never news. */
  watchLogin: string | undefined;
  /** The PR's author. A Pickle may push and reply with a folder-specific account that is also the PR's author. */
  prAuthorLogin: string | undefined;
  /** Whether new activity is noted at all: false while the card's "PR 지켜보기" is off. */
  watching: boolean;
}

/**
 * Whether an event is something another person wrote that a Pickle should hear about. What the watching account or the PR's author
 * wrote is never news, at any time: Pickles write as one of them, and the user's own words need no hand-off. An approval is not
 * among them: it is news only while auto-management runs (`isApproval`).
 */
export function isHumanActivity(event: RecentEvent, context: ActivityContext): boolean {
  if (event.verdict === "approved" || event.verdict === "dismissed") return false;
  return !event.author.isBot && isOtherAccount(event.author.login, context);
}

/**
 * A review a bot submitted (a comment review or a request for changes) from another account. News only while auto-management runs
 * (2026-12-16, PR #109): an AI review App may be the only reviewer a repository has. A bot's plain comments stay out, at any time:
 * dependabot, coverage, and CI bots write those.
 */
function isBotReview(event: RecentEvent, context: ActivityContext): boolean {
  if (event.kind !== "review" || !event.author.isBot || event.verdict === "approved" || event.verdict === "dismissed") return false;
  return isOtherAccount(event.author.login, context);
}

/** Bot approvals, unlike bot comments, can change whether the Pickle should merge. */
function isApproval(event: RecentEvent, context: ActivityContext): boolean {
  return event.kind === "review" && event.verdict === "approved" && isOtherAccount(event.author.login, context);
}

function isOtherAccount(actorLogin: string, context: ActivityContext): boolean {
  const login = actorLogin.toLowerCase();
  if (context.watchLogin !== undefined && login === context.watchLogin.toLowerCase()) return false;
  if (context.prAuthorLogin !== undefined && login === context.prAuthorLogin.toLowerCase()) return false;
  return true;
}

/** Auto-management runs on this PR: approvals, full CI passes, and conflicts are news only then (docs/github-connector-plan.md 5.3). */
function autoManaging(record: FollowedPrRecord, context: ActivityContext): boolean {
  return context.watching && record.autoManage && !record.autoManagePaused && record.state === "open";
}

export interface Observation {
  record: FollowedPrRecord;
  /** Whether anything the user sees (the activity, the state, the follow period) changed. */
  changed: boolean;
}

/**
 * Folds a fresh read of the PR into its record: the state (a merge ends auto-management and starts the 14 days), new human
 * reviews and comments after the cursor, a CI failure of a head not raised yet, and the loop guards' counters. While
 * auto-management runs, reviews submitted by bots, approvals from people or bots, a full CI pass of a head not raised yet, and a
 * head that conflicts with the base branch are news too. A CI result that waits to be handed over and is no longer true (a pass after a new commit, a failure after a pass) is
 * taken back, and so is a conflict a read shows gone.
 */
export function observe(record: FollowedPrRecord, status: PullRequestStatus, context: ActivityContext): Observation {
  let next: FollowedPrRecord = { ...record };
  let changed = false;

  if (status.state !== record.state) {
    next.state = status.state;
    changed = true;
    if (status.state === "open") delete next.followUntilMs;
    else next.followUntilMs = context.nowMs + CLOSED_FOLLOW_MS;
  } else if (status.state !== "open" && next.followUntilMs === undefined) {
    next.followUntilMs = context.nowMs + CLOSED_FOLLOW_MS;
    changed = true;
  }

  const fresh = status.recent.filter((event) => event.atMs > record.cursorAtMs);
  if (fresh.length > 0) {
    // With the card's switch off the cursor still moves, so what happened meanwhile is not news when it is turned on.
    next.cursorAtMs = Math.max(next.cursorAtMs, ...fresh.map((event) => event.atMs));
    const managing = autoManaging(next, context);
    const reviewsAndComments = context.watching ? fresh.filter((event) => isHumanActivity(event, context) || (managing && isBotReview(event, context))) : [];
    if (reviewsAndComments.length > 0) {
      next = addReviewsAndComments(next, reviewsAndComments);
      changed = true;
    }
    const approvals = managing ? fresh.filter((event) => isApproval(event, context)) : [];
    if (approvals.length > 0) {
      next = addApprovals(next, approvals);
      changed = true;
    }
  }
  const current = dropStalePass(next, status);
  if (current !== next) {
    next = current;
    changed = true;
  }
  if (context.watching) {
    if (status.state === "open") {
      const raised = raiseCiFailure(next, status, context.nowMs);
      if (raised !== next) {
        next = raised;
        changed = true;
      }
    }
  }

  if (status.ci.state === "passing") {
    const restarted = restartCiCount(next);
    if (restarted !== next) {
      next = restarted;
      changed = true;
    }
    const passed = raiseCiPass(next, status, context);
    if (passed !== next) {
      next = passed;
      changed = true;
    }
  }

  const conflict = raiseConflict(next, status, context);
  if (conflict !== next) {
    next = conflict;
    changed = true;
  }
  return { record: next, changed };
}

/**
 * The head conflicts with the base branch (2026-11: with a conflict GitHub runs no new CI, so nothing else would ever wake the
 * Pickle). Raised once per head while auto-management runs. A read that shows no conflict forgets the head and takes back a conflict
 * not handed over yet, so the same head conflicting again later (the base moved) is news again. So does a new head, even before
 * GitHub has worked out whether it conflicts: what waits is about a commit that is gone (TLA+ `InvNoStaleConflict`, 11.11).
 */
function raiseConflict(record: FollowedPrRecord, status: PullRequestStatus, context: ActivityContext): FollowedPrRecord {
  const current = record.conflictedHead !== undefined && record.conflictedHead !== status.headSha ? withoutConflict(record) : record;
  if (status.mergeStateStatus !== "DIRTY") return NOT_CONFLICTING.has(status.mergeStateStatus) ? withoutConflict(current) : current;
  if (status.state !== "open" || !autoManaging(current, context) || current.conflictedHead === status.headSha) return current;
  return addConflict(current, status, context.nowMs);
}

function addConflict(record: FollowedPrRecord, status: PullRequestStatus, nowMs: number): FollowedPrRecord {
  const activity = record.activity ?? emptyActivity(nowMs);
  const counts = { ...activity.counts, conflicts: activity.counts.conflicts + 1 };
  const firstAtMs = isFullySent(activity) ? nowMs : activity.firstAtMs;
  return { ...record, conflictedHead: status.headSha, activity: { ...activity, counts, firstAtMs, atMs: Math.max(activity.atMs, nowMs) } };
}

function withoutConflict(record: FollowedPrRecord): FollowedPrRecord {
  const unsent = record.activity ? record.activity.counts.conflicts - record.activity.sent.conflicts : 0;
  if (record.conflictedHead === undefined && unsent === 0) return record;
  const next = { ...record };
  delete next.conflictedHead;
  if (!record.activity || unsent === 0) return next;
  return withActivityUnlessEmpty(next, { ...record.activity, counts: { ...record.activity.counts, conflicts: record.activity.sent.conflicts } });
}

/**
 * A single pass starts the same-job count over (plan 5.4), the one the activity shows included. Every CI failure not handed over yet
 * is over with it, a held-back stuck one too: it is neither handed over late nor named beside the pass in one message. The same
 * record comes back when there was nothing to restart.
 */
function restartCiCount(record: FollowedPrRecord): FollowedPrRecord {
  const attempts = record.activity?.ciAttempts;
  const unsentFailures = record.activity ? record.activity.counts.ciFailures - record.activity.sent.ciFailures : 0;
  if (record.sameJobFailCount === 0 && record.sameJobName === undefined && attempts === undefined && unsentFailures === 0) return record;
  const next: FollowedPrRecord = { ...record, sameJobFailCount: 0 };
  delete next.sameJobName;
  if (!record.activity || (attempts === undefined && unsentFailures === 0)) return next;
  const activity: StoredActivity = { ...record.activity, counts: { ...record.activity.counts, ciFailures: record.activity.sent.ciFailures } };
  delete activity.ciAttempts;
  if (activity.counts.ciFailures === 0) delete activity.failingJob;
  return withActivityUnlessEmpty(next, activity);
}

/**
 * A full CI pass not handed over yet is a claim about the head as it was read then. Once a read shows something else (a new commit,
 * a job running again, a failure), the claim goes instead of reaching the Pickle late, and so does the memory of the pass, so the
 * head passing in full again is news. A pass already handed over stays remembered: `seenByPickle` decides about that one.
 */
function dropStalePass(record: FollowedPrRecord, status: PullRequestStatus): FollowedPrRecord {
  const activity = record.activity;
  if (!activity || activity.counts.ciPasses === activity.sent.ciPasses) return record;
  if (status.ci.state === "passing" && status.ci.running === 0 && status.ci.total > 0 && record.passedCiHead === status.headSha) return record;
  const next = { ...record };
  delete next.passedCiHead;
  return withActivityUnlessEmpty(next, { ...activity, counts: { ...activity.counts, ciPasses: activity.sent.ciPasses } });
}

/** A copy of the record with this activity, or with none when nothing in it waits and no Pickle is responding to it. */
function withActivityUnlessEmpty(record: FollowedPrRecord, activity: StoredActivity): FollowedPrRecord {
  const next = { ...record };
  if (activity.handling === "none" && totalOf(differenceOf(activity.counts, activity.sent)) === 0) delete next.activity;
  else next.activity = activity;
  return next;
}

/**
 * Reviews and comments go into one count each, whoever wrote them: the message names the writers (a bot's login says it is one),
 * and the chip, the popover, and the conversation line need no kind of their own for a bot's review.
 */
function addReviewsAndComments(record: FollowedPrRecord, events: readonly RecentEvent[]): FollowedPrRecord {
  const activity = record.activity ?? emptyActivity(Math.min(...events.map((event) => event.atMs)));
  const counts = { ...activity.counts };
  const actors = [...activity.actors];
  for (const event of events) {
    if (event.kind === "review") counts.reviews += 1;
    else counts.comments += 1;
    if (!actors.includes(event.author.login)) actors.push(event.author.login);
  }
  const atMs = Math.max(activity.atMs, ...events.map((event) => event.atMs));
  // A burst that follows a hand-off starts a new window of its own.
  const firstAtMs = isFullySent(activity) ? Math.min(...events.map((event) => event.atMs)) : activity.firstAtMs;
  return { ...record, activity: { ...activity, counts, actors, atMs, firstAtMs } };
}

function addApprovals(record: FollowedPrRecord, events: readonly RecentEvent[]): FollowedPrRecord {
  const activity = record.activity ?? emptyActivity(Math.min(...events.map((event) => event.atMs)));
  // After a hand-off the names start over, so the next message names only who approved since.
  const approvers = isFullySent(activity) ? [] : [...(activity.approvers ?? [])];
  for (const event of events) if (!approvers.includes(event.author.login)) approvers.push(event.author.login);
  const counts = { ...activity.counts, approvals: activity.counts.approvals + events.length };
  const atMs = Math.max(activity.atMs, ...events.map((event) => event.atMs));
  const firstAtMs = isFullySent(activity) ? Math.min(...events.map((event) => event.atMs)) : activity.firstAtMs;
  return { ...record, activity: { ...activity, counts, approvers, atMs, firstAtMs } };
}

/**
 * Every CI job of the head finished and passed. The head is remembered whatever the switch says, and the pass is raised only while
 * auto-management runs, once per head (turning auto-management on raises a pass that stands then: `raiseStanding`). The pass ends
 * the failure of this head, so the head failing again later is raised again.
 */
function raiseCiPass(record: FollowedPrRecord, status: PullRequestStatus, context: ActivityContext): FollowedPrRecord {
  if (status.ci.running > 0 || status.ci.total === 0 || record.passedCiHead === status.headSha) return record;
  const passed = withoutCiHead({ ...record, passedCiHead: status.headSha }, "handedCiHead", status.headSha);
  if (!autoManaging(record, context)) return passed;
  const activity = record.activity ?? emptyActivity(context.nowMs);
  const counts = { ...activity.counts, ciPasses: activity.counts.ciPasses + 1 };
  const firstAtMs = isFullySent(activity) ? context.nowMs : activity.firstAtMs;
  return { ...passed, activity: { ...activity, counts, firstAtMs, atMs: Math.max(activity.atMs, context.nowMs) } };
}

/** The record without its memory of this head's last pass or failure, so the next finished result of the head is news again. */
function withoutCiHead(record: FollowedPrRecord, key: "passedCiHead" | "handedCiHead", headSha: string): FollowedPrRecord {
  if (record[key] !== headSha) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * CI failed on a head that was not raised yet, and every job has finished: one activity per head commit. The failure ends the pass
 * of this head, so the head passing again later (a re-run) is raised again.
 */
function raiseCiFailure(record: FollowedPrRecord, status: PullRequestStatus, nowMs: number): FollowedPrRecord {
  if (status.ci.state !== "failing" || status.ci.running > 0 || record.handedCiHead === status.headSha) return record;
  const failing = status.ciJobs.filter((job) => job.state === "failing").map((job) => job.name);
  const job = failing[0];
  const sameJob = record.sameJobName !== undefined && failing.includes(record.sameJobName);
  const attempts = sameJob ? record.sameJobFailCount + 1 : 1;
  const sameJobName = sameJob ? record.sameJobName : job;
  const activity = record.activity ?? emptyActivity(nowMs);
  const counts = { ...activity.counts, ciFailures: activity.counts.ciFailures + 1 };
  const firstAtMs = isFullySent(activity) ? nowMs : activity.firstAtMs;
  const raised: StoredActivity = { ...activity, counts, firstAtMs, atMs: Math.max(activity.atMs, nowMs) };
  if (job !== undefined) raised.failingJob = job;
  // Set or removed outright, so a count left from an earlier streak never survives a failure that starts a new one.
  if (attempts > 1) raised.ciAttempts = attempts;
  else delete raised.ciAttempts;
  const failed = withoutCiHead(record, "passedCiHead", status.headSha);
  return { ...failed, handedCiHead: status.headSha, ...(sameJobName === undefined ? {} : { sameJobName }), sameJobFailCount: attempts, activity: raised };
}

function emptyActivity(atMs: number): StoredActivity {
  return { counts: { ...NO_COUNTS }, sent: { ...NO_COUNTS }, actors: [], firstAtMs: atMs, atMs, handling: "none" };
}

/**
 * Nothing of the activity waits to be handed over, so what comes next starts a batch window of its own. A CI failure held back as
 * stuck waits for nothing: it would otherwise keep the first window open for good, and a later review would go out with no window.
 */
function isFullySent(activity: StoredActivity): boolean {
  return totalOf(unsentOf(activity)) === 0;
}

function unsentOf(activity: StoredActivity): ActivityCounts {
  const stuck = (activity.ciAttempts ?? 0) >= SAME_JOB_FAILURE_LIMIT;
  const unsent = differenceOf(activity.counts, activity.sent);
  return stuck ? { ...unsent, ciFailures: 0 } : unsent;
}

function differenceOf(counts: ActivityCounts, sent: ActivityCounts): ActivityCounts {
  const next = { ...NO_COUNTS };
  for (const key of ACTIVITY_COUNT_KEYS) next[key] = counts[key] - sent[key];
  return next;
}

function sumOf(a: ActivityCounts, b: ActivityCounts): ActivityCounts {
  const next = { ...NO_COUNTS };
  for (const key of ACTIVITY_COUNT_KEYS) next[key] = a[key] + b[key];
  return next;
}

/** What has come since the last hand-off; CI failures of a job that failed too many times are left out, they are the user's to look at. */
export function unsentCounts(record: FollowedPrRecord): ActivityCounts {
  return record.activity ? unsentOf(record.activity) : { ...NO_COUNTS };
}

export function totalOf(counts: ActivityCounts): number {
  return ACTIVITY_COUNT_KEYS.reduce((total, key) => total + counts[key], 0);
}

export type AutoHandOffDecision =
  | { kind: "none" }
  /** Something is waiting for the batch window to end. */
  | { kind: "wait"; untilMs: number }
  | { kind: "send"; counts: ActivityCounts }
  /** More than 30 hand-offs in a day: auto-management stops until the user turns it on again. */
  | { kind: "pause" };

/** Whether the PR's waiting activity goes to its Pickle now. Only an open PR with auto-management on hands anything over by itself. */
export function decideAutoHandOff(record: FollowedPrRecord, context: Pick<ActivityContext, "nowMs" | "watching">): AutoHandOffDecision {
  if (!context.watching || !record.autoManage || record.autoManagePaused || record.state !== "open" || !record.activity) return { kind: "none" };
  const counts = unsentCounts(record);
  if (totalOf(counts) === 0) return { kind: "none" };
  const dueAt = record.activity.firstAtMs + BATCH_WINDOW_MS;
  if (context.nowMs < dueAt) return { kind: "wait", untilMs: dueAt };
  if (handOffsInLastDay(record, context.nowMs) >= HANDOFF_LIMIT_PER_DAY) return { kind: "pause" };
  return { kind: "send", counts };
}

export function handOffsInLastDay(record: FollowedPrRecord, nowMs: number): number {
  return record.handoffTimesMs.filter((at) => at > nowMs - DAY_MS).length;
}

/** What an automatic hand-off is recorded as: the mark the popover draws, and the style's name for the neutral one. */
export interface HandedStyle {
  handling: Exclude<HandlingState, "none">;
  styleName: string;
}

/** The record after an automatic hand-off was delivered. */
export function afterAutoHandOff(record: FollowedPrRecord, nowMs: number, handed: HandedStyle): FollowedPrRecord {
  const activity = record.activity;
  if (!activity) return record;
  const counts = unsentCounts(record);
  return {
    ...record,
    lastWakeAtMs: nowMs,
    handoffTimesMs: [...record.handoffTimesMs.filter((at) => at > nowMs - DAY_MS), nowMs],
    activity: {
      ...activity,
      sent: sumOf(activity.sent, counts),
      handling: handed.handling,
      handedAtMs: nowMs,
      ...(handed.handling === "handed" ? { handedStyleName: handed.styleName } : {}),
    },
  };
}

/**
 * A hand-off wakes the Pickle, and it reads the pull request as it is then. `status` is what the Host last read, so it stands for what
 * the Pickle saw: unless that was the head's finished pass (or failure), the memory of having raised one for this head goes, and the
 * result is news once it is in. Without this a Pickle woken while a job still ran (a workflow that starts after a review, a re-run)
 * was never told how it ended, because the head had "passed" once before. With nothing read, both memories go.
 */
export function seenByPickle(record: FollowedPrRecord, status: PullRequestStatus | undefined): FollowedPrRecord {
  const finished = status !== undefined && status.ci.running === 0 && status.ci.total > 0;
  let next = record;
  if (!(finished && status.ci.state === "passing")) next = forgetCiHead(next, "passedCiHead", status?.headSha);
  if (!(finished && status.ci.state === "failing")) next = forgetCiHead(next, "handedCiHead", status?.headSha);
  return next;
}

/** Like `withoutCiHead`, and with no head named (nothing was read) the memory goes whatever head it is of. */
function forgetCiHead(record: FollowedPrRecord, key: "passedCiHead" | "handedCiHead", headSha: string | undefined): FollowedPrRecord {
  if (record[key] === undefined) return record;
  return withoutCiHead(record, key, headSha ?? record[key]);
}

/** Whether this change of the switch starts auto-management: from off, or from the safety net's stop. */
export function turnsAutoManageOn(record: FollowedPrRecord, on: boolean | undefined): boolean {
  return on === true && (!record.autoManage || record.autoManagePaused);
}

/**
 * Auto-management was just turned on (docs/github-connector-plan.md 5.3, 2026-11-12): what stands on the pull request now goes to
 * the Pickle once, so a PR that was approved and green before the switch does not sit there untouched. `status` is the Host's last
 * read. Raised: standing approvals from other accounts, a conflict with the base branch, and the finished CI result of the head
 * (a pass, or a failure unless that job is held back as stuck). They are facts of before now, so they wait for no batch window; a
 * review that is still inside its own window keeps it. While CI still runs, or with nothing read, the head's CI memories go instead,
 * and the result is news when it is in.
 */
export function raiseStanding(record: FollowedPrRecord, status: PullRequestStatus | undefined, context: ActivityContext): FollowedPrRecord {
  if (!status) return seenByPickle(unsentCounts(record).conflicts > 0 ? record : forgetConflict(record), undefined);
  const next = raiseStandingConflict(raiseStandingApprovals(record, status, context), status, context.nowMs);
  const finished = status.ci.running === 0 && status.ci.total > 0;
  if (finished && status.ci.state === "passing") return raiseStandingPass(next, status, context.nowMs);
  if (finished && status.ci.state === "failing") return raiseStandingFailure(next, status, context.nowMs);
  return seenByPickle(next, status);
}

function raiseStandingApprovals(record: FollowedPrRecord, status: PullRequestStatus, context: ActivityContext): FollowedPrRecord {
  const approvers = status.reviewers.filter((reviewer) => reviewer.verdict === "approved" && isOtherAccount(reviewer.login, context)).map((reviewer) => reviewer.login);
  if (approvers.length === 0 || unsentCounts(record).approvals > 0) return record;
  // After a hand-off the names start over, as in `addApprovals`.
  const names = !record.activity || isFullySent(record.activity) ? [] : [...(record.activity.approvers ?? [])];
  for (const login of approvers) if (!names.includes(login)) names.push(login);
  const activity = standingActivity(record, context.nowMs);
  return { ...record, activity: { ...activity, counts: { ...activity.counts, approvals: activity.counts.approvals + approvers.length }, approvers: names } };
}

/**
 * A conflict that stands is raised. One that is not standing in the last read leaves no memory: a conflict the user closed while
 * auto-management was off would otherwise make the next conflicted read look handed over already, and the Pickle never heard of it
 * (TLA+ `InvNoStallConflict`, 11.11). A read that shows no conflict takes back a waiting one as well. While GitHub still works it
 * out, a waiting conflict keeps its head: without it a later read could not tell that it is about a commit that is gone
 * (`InvNoStaleConflict`).
 */
function raiseStandingConflict(record: FollowedPrRecord, status: PullRequestStatus, nowMs: number): FollowedPrRecord {
  if (status.state !== "open" || NOT_CONFLICTING.has(status.mergeStateStatus)) return withoutConflict(record);
  if (status.mergeStateStatus !== "DIRTY") return unsentCounts(record).conflicts > 0 ? record : forgetConflict(record);
  if (unsentCounts(record).conflicts > 0) return record;
  const activity = standingActivity(record, nowMs);
  return { ...record, conflictedHead: status.headSha, activity: { ...activity, counts: { ...activity.counts, conflicts: activity.counts.conflicts + 1 } } };
}

function forgetConflict(record: FollowedPrRecord): FollowedPrRecord {
  if (record.conflictedHead === undefined) return record;
  const next = { ...record };
  delete next.conflictedHead;
  return next;
}

function raiseStandingPass(record: FollowedPrRecord, status: PullRequestStatus, nowMs: number): FollowedPrRecord {
  if (unsentCounts(record).ciPasses > 0) return record;
  const activity = standingActivity(record, nowMs);
  const passed = withoutCiHead({ ...record, passedCiHead: status.headSha }, "handedCiHead", status.headSha);
  return { ...passed, activity: { ...activity, counts: { ...activity.counts, ciPasses: activity.counts.ciPasses + 1 } } };
}

/** A failure that already waits is not raised twice, and one held back as stuck stays held back: turning the switch does not lift that guard. */
function raiseStandingFailure(record: FollowedPrRecord, status: PullRequestStatus, nowMs: number): FollowedPrRecord {
  const waiting = record.activity ? record.activity.counts.ciFailures - record.activity.sent.ciFailures : 0;
  if (waiting > 0 || record.sameJobFailCount >= SAME_JOB_FAILURE_LIMIT) return record;
  const activity = standingActivity(record, nowMs);
  const job = status.ciJobs.find((entry) => entry.state === "failing")?.name;
  const raised: StoredActivity = { ...activity, counts: { ...activity.counts, ciFailures: activity.counts.ciFailures + 1 } };
  if (job !== undefined) raised.failingJob = job;
  if (record.sameJobFailCount > 1) raised.ciAttempts = record.sameJobFailCount;
  return { ...withoutCiHead(record, "passedCiHead", status.headSha), handedCiHead: status.headSha, activity: raised };
}

/** The activity a standing fact is added to: an existing one keeps its window while something in it still waits; otherwise it is due now. */
function standingActivity(record: FollowedPrRecord, nowMs: number): StoredActivity {
  const dueNowMs = nowMs - BATCH_WINDOW_MS;
  const activity = record.activity ?? emptyActivity(dueNowMs);
  return { ...activity, firstAtMs: isFullySent(activity) ? dueNowMs : activity.firstAtMs, atMs: Math.max(activity.atMs, nowMs) };
}

/** The user handed the activity over or opened it on GitHub: nothing is new any more. */
export function afterUserLooked(record: FollowedPrRecord, nowMs: number): FollowedPrRecord {
  const next: FollowedPrRecord = { ...record, lastSeenAtMs: nowMs };
  delete next.activity;
  return next;
}

/**
 * The user opened the PR on GitHub from the popover. Without auto-management that is the user taking it, so nothing is new any more.
 * While auto-management runs, opening the page is only looking: what the Pickle has not been handed yet still goes when its batch
 * window ends (2026-11-09, a review dismissed this way never reached the Pickle).
 */
export function afterOpenedOnGitHub(record: FollowedPrRecord, nowMs: number, watching: boolean): FollowedPrRecord {
  const autoHandsOver = watching && record.autoManage && !record.autoManagePaused && record.state === "open";
  if (autoHandsOver && totalOf(unsentCounts(record)) > 0) return { ...record, lastSeenAtMs: nowMs };
  return afterUserLooked(record, nowMs);
}

/** The user hands over by pressing the button: everything that came goes, whatever the auto switch says. */
export function allCounts(record: FollowedPrRecord): ActivityCounts {
  return record.activity ? { ...record.activity.counts } : { ...NO_COUNTS };
}

/**
 * A Pickle that was handed activity has finished its work (it is idle for a while): the "Pickle is responding" mark ends, and what
 * came after the hand-off stays as new activity.
 */
export function afterPickleSettled(record: FollowedPrRecord, nowMs: number, settledForMs: number): FollowedPrRecord {
  const activity = record.activity;
  if (!activity || activity.handling === "none" || activity.handedAtMs === undefined || nowMs - activity.handedAtMs < settledForMs) return record;
  // What is left is everything that came after the hand-off, including a CI failure that is held back for the user to see.
  const remaining = differenceOf(activity.counts, activity.sent);
  const next: FollowedPrRecord = { ...record, lastSeenAtMs: nowMs };
  if (totalOf(remaining) === 0) {
    delete next.activity;
    return next;
  }
  next.activity = { ...activity, counts: remaining, sent: { ...NO_COUNTS }, handling: "none" };
  if (remaining.approvals === 0) delete next.activity.approvers;
  delete next.activity.handedAtMs;
  delete next.activity.handedStyleName;
  return next;
}

/**
 * Turns auto-management on or off for one PR (`on` absent leaves the switch and a pause alone), and sets its response style and note when they are given (the note's empty text clears
 * it). Turning it on again after the safety net stopped it clears that stop.
 */
export function withAutoManage(record: FollowedPrRecord, on: boolean | undefined, change: { styleId?: string | undefined; note?: string | undefined }): FollowedPrRecord {
  const next: FollowedPrRecord = { ...record, autoManage: on ?? record.autoManage };
  if (change.styleId !== undefined) next.responseStyleId = change.styleId;
  if (change.note !== undefined) {
    if (change.note === "") delete next.note;
    else next.note = change.note;
  }
  // Only an explicit turning on (from off, or from the safety net's stop) starts the day's count over. A style or note change sends no
  // `on`, so it neither ends a pause nor gives the hand-off limit a fresh start; an older client that resends `on: true` with a note
  // to a PR that is already running keeps its count as well.
  if (turnsAutoManageOn(record, on)) {
    next.autoManagePaused = false;
    next.handoffTimesMs = [];
  }
  return next;
}

/** The record after the safety net paused auto-management. */
export function paused(record: FollowedPrRecord): FollowedPrRecord {
  return { ...record, autoManagePaused: true };
}
