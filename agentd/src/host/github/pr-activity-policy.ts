import type { ActivityCounts, FollowedPrRecord, StoredActivity } from "./follow-store.js";
import type { PullRequestStatus, RecentEvent } from "./pr-types.js";

/**
 * What counts as new on a followed PR, when it is handed to a Pickle, and when the guards stop it (docs/github-connector-plan.md
 * 5.3 and 5.4). Pure: the record and the PR's latest status go in, the next record comes out, and the clock is an argument.
 */

/** Events that arrive within this long of the first one go into one hand-off. */
export const BATCH_WINDOW_MS = 2 * 60_000;
/** A comment the watching account wrote within this long after its Pickle's turn ended is the Pickle's own. */
export const OWN_COMMENT_GRACE_MS = 2 * 60_000;
/** The same CI job failing on this many heads in a row stops the hand-offs and is told to the user. */
export const SAME_JOB_FAILURE_LIMIT = 5;
export const HANDOFF_LIMIT_PER_DAY = 30;
const DAY_MS = 24 * 3_600_000;
/** After a merge or a close, human comments are still taken for this long. */
export const CLOSED_FOLLOW_MS = 14 * DAY_MS;

export const NO_COUNTS: ActivityCounts = { reviews: 0, comments: 0, ciFailures: 0 };

/** What the clients are told a Pickle's run looks like; `lastTurnEndedAtMs` is the end of its latest turn, when known. */
export interface PickleRunInfo {
  running: boolean;
  lastTurnEndedAtMs?: number;
}

export interface ActivityContext {
  nowMs: number;
  /** The account the watch reads as. Reviews and comments it wrote may be a Pickle's own. */
  watchLogin: string | undefined;
  hasOwnCommentId(id: string): boolean;
  run: PickleRunInfo | undefined;
  /** Whether new activity is noted at all: false while the card's "PR 따라가기" is off. */
  watching: boolean;
}

/** Whether an event is something a person wrote that a Pickle should hear about. */
export function isHumanActivity(event: RecentEvent, context: ActivityContext): boolean {
  if (event.author.isBot) return false;
  // An approval is shown in the chip and the popover, and never handed over.
  if (event.verdict === "approved" || event.verdict === "dismissed") return false;
  if (context.watchLogin !== undefined && event.author.login.toLowerCase() === context.watchLogin.toLowerCase()) {
    if (context.hasOwnCommentId(event.id)) return false;
    // Pickles write as the watching account: what it wrote while a Pickle ran, or just after, is the Pickle's.
    const run = context.run;
    if (run?.running) return false;
    if (run?.lastTurnEndedAtMs !== undefined && event.atMs <= run.lastTurnEndedAtMs + OWN_COMMENT_GRACE_MS) return false;
  }
  return true;
}

export interface Observation {
  record: FollowedPrRecord;
  /** Whether anything the user sees (the activity, the state, the follow period) changed. */
  changed: boolean;
}

/**
 * Folds a fresh read of the PR into its record: the state (a merge ends auto-management and starts the 14 days), new human
 * reviews and comments after the cursor, a CI failure of a head not raised yet, and the loop guards' counters.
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
    const human = context.watching ? fresh.filter((event) => isHumanActivity(event, context)) : [];
    if (human.length > 0) {
      next = addHumanEvents(next, human);
      changed = true;
    }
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

  if (status.ci.state === "passing" && (next.sameJobFailCount !== 0 || next.sameJobName !== undefined)) {
    // A job that passes again starts the count over.
    next = { ...next, sameJobFailCount: 0 };
    delete next.sameJobName;
  }
  return { record: next, changed };
}

function addHumanEvents(record: FollowedPrRecord, events: readonly RecentEvent[]): FollowedPrRecord {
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

/** CI failed on a head that was not raised yet, and every job has finished: one activity per head commit. */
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
  return {
    ...record,
    handedCiHead: status.headSha,
    ...(sameJobName === undefined ? {} : { sameJobName }),
    sameJobFailCount: attempts,
    activity: {
      ...activity,
      counts,
      firstAtMs,
      atMs: Math.max(activity.atMs, nowMs),
      ...(job === undefined ? {} : { failingJob: job }),
      ...(attempts > 1 ? { ciAttempts: attempts } : {}),
    },
  };
}

function emptyActivity(atMs: number): StoredActivity {
  return { counts: { ...NO_COUNTS }, sent: { ...NO_COUNTS }, actors: [], firstAtMs: atMs, atMs, handling: "none" };
}

function isFullySent(activity: StoredActivity): boolean {
  return activity.counts.reviews === activity.sent.reviews && activity.counts.comments === activity.sent.comments && activity.counts.ciFailures === activity.sent.ciFailures;
}

/** What has come since the last hand-off; CI failures of a job that failed too many times are left out, they are the user's to look at. */
export function unsentCounts(record: FollowedPrRecord): ActivityCounts {
  const activity = record.activity;
  if (!activity) return { ...NO_COUNTS };
  const stuck = (activity.ciAttempts ?? 0) >= SAME_JOB_FAILURE_LIMIT;
  return {
    reviews: activity.counts.reviews - activity.sent.reviews,
    comments: activity.counts.comments - activity.sent.comments,
    ciFailures: stuck ? 0 : activity.counts.ciFailures - activity.sent.ciFailures,
  };
}

export function totalOf(counts: ActivityCounts): number {
  return counts.reviews + counts.comments + counts.ciFailures;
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

/** The record after an automatic hand-off was delivered. */
export function afterAutoHandOff(record: FollowedPrRecord, nowMs: number): FollowedPrRecord {
  const activity = record.activity;
  if (!activity) return record;
  const counts = unsentCounts(record);
  return {
    ...record,
    lastWakeAtMs: nowMs,
    handoffTimesMs: [...record.handoffTimesMs.filter((at) => at > nowMs - DAY_MS), nowMs],
    activity: {
      ...activity,
      sent: { reviews: activity.sent.reviews + counts.reviews, comments: activity.sent.comments + counts.comments, ciFailures: activity.sent.ciFailures + counts.ciFailures },
      handling: record.responseMode === "act" ? "acting" : "asking",
      handedAtMs: nowMs,
    },
  };
}

/** The user handed the activity over or opened it on GitHub: nothing is new any more. */
export function afterUserLooked(record: FollowedPrRecord, nowMs: number): FollowedPrRecord {
  const next: FollowedPrRecord = { ...record, lastSeenAtMs: nowMs };
  delete next.activity;
  return next;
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
  const remaining = { reviews: activity.counts.reviews - activity.sent.reviews, comments: activity.counts.comments - activity.sent.comments, ciFailures: activity.counts.ciFailures - activity.sent.ciFailures };
  const next: FollowedPrRecord = { ...record, lastSeenAtMs: nowMs };
  if (totalOf(remaining) === 0) {
    delete next.activity;
    return next;
  }
  next.activity = { ...activity, counts: remaining, sent: { ...NO_COUNTS }, handling: "none" };
  delete next.activity.handedAtMs;
  return next;
}

/** Turns auto-management on or off for one PR. Turning it on again clears the stop the safety net made. */
export function withAutoManage(record: FollowedPrRecord, on: boolean, mode: FollowedPrRecord["responseMode"] | undefined): FollowedPrRecord {
  const next: FollowedPrRecord = { ...record, autoManage: on, responseMode: mode ?? record.responseMode };
  if (on) {
    next.autoManagePaused = false;
    next.handoffTimesMs = [];
  }
  return next;
}

/** The record after the safety net paused auto-management. */
export function paused(record: FollowedPrRecord): FollowedPrRecord {
  return { ...record, autoManagePaused: true };
}
