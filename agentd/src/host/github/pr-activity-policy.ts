import { ACTIVITY_COUNT_KEYS, type ActivityCounts, type FollowedPrRecord, type HandlingState, type StoredActivity } from "./follow-store.js";
import type { PullRequestStatus, RecentEvent } from "./pr-types.js";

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

export const NO_COUNTS: ActivityCounts = { reviews: 0, comments: 0, ciFailures: 0, approvals: 0, ciPasses: 0 };

/** What the clients are told a Pickle's run looks like; `lastTurnEndedAtMs` is the end of its latest turn, when known. */
export interface PickleRunInfo {
  running: boolean;
  lastTurnEndedAtMs?: number;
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
 * among them: it is news only while auto-management runs (`isHumanApproval`).
 */
export function isHumanActivity(event: RecentEvent, context: ActivityContext): boolean {
  if (event.verdict === "approved" || event.verdict === "dismissed") return false;
  return isFromAnotherPerson(event, context);
}

/** An approval another person gave. Without auto-management it is only shown in the chip and the popover. */
export function isHumanApproval(event: RecentEvent, context: ActivityContext): boolean {
  return event.kind === "review" && event.verdict === "approved" && isFromAnotherPerson(event, context);
}

function isFromAnotherPerson(event: RecentEvent, context: ActivityContext): boolean {
  if (event.author.isBot) return false;
  const login = event.author.login.toLowerCase();
  if (context.watchLogin !== undefined && login === context.watchLogin.toLowerCase()) return false;
  if (context.prAuthorLogin !== undefined && login === context.prAuthorLogin.toLowerCase()) return false;
  return true;
}

/** Auto-management runs on this PR: approvals and full CI passes are news only then (docs/github-connector-plan.md 5.3). */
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
 * auto-management runs, human approvals and a full CI pass of a head not raised yet are news too.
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
    const approvals = autoManaging(next, context) ? fresh.filter((event) => isHumanApproval(event, context)) : [];
    if (approvals.length > 0) {
      next = addApprovals(next, approvals);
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
  return { record: next, changed };
}

/**
 * A single pass starts the same-job count over (plan 5.4), the one the activity shows included. A failure held back as stuck is over
 * with it, so it is not handed over late. The same record comes back when there was nothing to restart.
 */
function restartCiCount(record: FollowedPrRecord): FollowedPrRecord {
  const attempts = record.activity?.ciAttempts;
  if (record.sameJobFailCount === 0 && record.sameJobName === undefined && attempts === undefined) return record;
  const next: FollowedPrRecord = { ...record, sameJobFailCount: 0 };
  delete next.sameJobName;
  if (!record.activity || attempts === undefined) return next;
  const activity: StoredActivity = { ...record.activity };
  delete activity.ciAttempts;
  if (attempts >= SAME_JOB_FAILURE_LIMIT) {
    activity.counts = { ...activity.counts, ciFailures: activity.sent.ciFailures };
    delete activity.failingJob;
  }
  if (activity.handling === "none" && totalOf(differenceOf(activity.counts, activity.sent)) === 0) delete next.activity;
  else next.activity = activity;
  return next;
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
 * Every CI job of the head finished and passed. The head is remembered whatever the switch says, so a pass that came before
 * auto-management was turned on is not news when it is; it is raised only while auto-management runs, once per head.
 */
function raiseCiPass(record: FollowedPrRecord, status: PullRequestStatus, context: ActivityContext): FollowedPrRecord {
  if (status.ci.running > 0 || status.ci.total === 0 || record.passedCiHead === status.headSha) return record;
  if (!autoManaging(record, context)) return { ...record, passedCiHead: status.headSha };
  const activity = record.activity ?? emptyActivity(context.nowMs);
  const counts = { ...activity.counts, ciPasses: activity.counts.ciPasses + 1 };
  const firstAtMs = isFullySent(activity) ? context.nowMs : activity.firstAtMs;
  return { ...record, passedCiHead: status.headSha, activity: { ...activity, counts, firstAtMs, atMs: Math.max(activity.atMs, context.nowMs) } };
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
  const raised: StoredActivity = { ...activity, counts, firstAtMs, atMs: Math.max(activity.atMs, nowMs) };
  if (job !== undefined) raised.failingJob = job;
  // Set or removed outright, so a count left from an earlier streak never survives a failure that starts a new one.
  if (attempts > 1) raised.ciAttempts = attempts;
  else delete raised.ciAttempts;
  return { ...record, handedCiHead: status.headSha, ...(sameJobName === undefined ? {} : { sameJobName }), sameJobFailCount: attempts, activity: raised };
}

function emptyActivity(atMs: number): StoredActivity {
  return { counts: { ...NO_COUNTS }, sent: { ...NO_COUNTS }, actors: [], firstAtMs: atMs, atMs, handling: "none" };
}

function isFullySent(activity: StoredActivity): boolean {
  return ACTIVITY_COUNT_KEYS.every((key) => activity.counts[key] === activity.sent[key]);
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
  const activity = record.activity;
  if (!activity) return { ...NO_COUNTS };
  const stuck = (activity.ciAttempts ?? 0) >= SAME_JOB_FAILURE_LIMIT;
  const unsent = differenceOf(activity.counts, activity.sent);
  return stuck ? { ...unsent, ciFailures: 0 } : unsent;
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
  if (on === true && (!record.autoManage || record.autoManagePaused)) {
    next.autoManagePaused = false;
    next.handoffTimesMs = [];
  }
  return next;
}

/** The record after the safety net paused auto-management. */
export function paused(record: FollowedPrRecord): FollowedPrRecord {
  return { ...record, autoManagePaused: true };
}
