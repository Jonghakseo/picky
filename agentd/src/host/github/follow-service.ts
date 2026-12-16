import { randomUUID } from "node:crypto";
import { isGhRateLimitOutput } from "../../domain/repository/gh-rate-limit.js";
import type { LogField } from "../../local-log.js";
import type { PickyGithubActivityReference } from "../../protocol-github-activity.js";
import { GithubConnectorError } from "./connector-service.js";
import type { GithubFollowStore, FollowedPrRecord } from "./follow-store.js";
import { newFollowedRecord } from "./follow-store.js";
import { prChangeHints, pullRequestHints, type PrChangeHint } from "./pr-creation-hints.js";
import {
  afterAutoHandOff,
  afterOpenedOnGitHub,
  afterPickleSettled,
  afterUserLooked,
  allCounts,
  decideAutoHandOff,
  observe,
  paused,
  raiseStanding,
  seenByPickle,
  totalOf,
  turnsAutoManageOn,
  withAutoManage,
  type HandedStyle,
  type PickleRunInfo,
} from "./pr-activity-policy.js";
import { branchDeletionPlan, checkAction, ghArguments, ghFailureMessage, isBranchAlreadyGone, PrActionRefusal, readAction, systemNote, type PrActionRequest, type SystemNote } from "./pr-actions.js";
import { buildHandOffContext, buildHandOffReference, joinHandOff, type HandOffInput, type HandOffTrigger } from "./pr-handoff-message.js";
import { buildStatusQuery, DETAIL_QUERY, DETAIL_THREAD_LIMIT, MAX_BATCH, parseDetail, parseStatusBatch, splitRepo } from "./pr-status-query.js";
import { buildSummary, buildUnreadableSummary } from "./pr-summary.js";
import { prKey, type PrRef, type PrState, type PullRequestDetail, type PullRequestStatus } from "./pr-types.js";
import type {
  GithubActionResultEvent,
  GithubConnectorSnapshot,
  GithubPullRequestDetailEvent,
  GithubPullRequestsUpdatedEvent,
  GithubResponsePreviewEvent,
  GithubResponseStylesUpdatedEvent,
  GithubSessionPullRequests,
} from "./protocol.js";
import { cadenceFor, type HeaderMap, type Throttle, type WatchCadence } from "./rate-limit-policy.js";
import {
  builtInRow,
  cleanInstruction,
  cleanName,
  cleanNote,
  defaultOf,
  isBuiltInStyleId,
  nameTaken,
  resolveStyles,
  StyleInvalid,
  styleOrDefault,
  type ResponseStyle,
  type StyleLanguage,
} from "./response-styles.js";
import { GithubReadError, type GraphqlRead, type ReadOptions, type ReadPriority, type RestRead, type RestReadOptions } from "./read-queue.js";
import type { GithubWatchStore } from "./watch-store.js";

/**
 * The Host's following of pull requests (docs/github-connector-plan.md 5 and 11.3). It links Pickles to PRs, watches them through the
 * read queue (a notification feed that says which PR changed, batched GraphQL reads that say how it is), keeps what is new on each,
 * hands it to the PR's Pickle when the user turned auto-management on, and runs the popover's actions.
 *
 * The policies are in `pr-activity-policy.ts`, `pr-actions.ts`, and `pr-status-query.ts`; this class is their sequencing and the
 * only owner of the follow store. Everything outside (the queue, the stored sessions, the repository worker, the daemons, `gh` in a
 * Pickle's folder) comes in through `FollowDeps`, so the behavior is tested with fakes and never touches a real account.
 */

export interface FollowQueue {
  graphql(query: string, variables?: Readonly<Record<string, string | number | boolean>>, options?: ReadOptions): Promise<GraphqlRead>;
  rest(path: string, options?: RestReadOptions): Promise<RestRead>;
  write<T>(work: () => Promise<T>): Promise<T>;
  throttle(): Throttle;
  /** A `gh` run outside the queue was refused for GitHub's request limit: the reads slow down too. */
  noteExternalLimit(headers: HeaderMap): void;
}

export interface PullRequestFound {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: PrState;
  isDraft: boolean;
}

export interface GhActionOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  spawnError?: string | undefined;
}

export interface FollowDeps {
  store: GithubFollowStore;
  watchStore: GithubWatchStore;
  queue: FollowQueue;
  connector: { snapshot(): GithubConnectorSnapshot; subscribe(listener: () => void): () => void; /** Looks at `gh` and its login again. */ refresh?(): Promise<void> };
  /** The session's stored file: its folder, and `archived`. Nothing when there is no such session. */
  readSession(sessionId: string): Promise<{ cwd?: string; archived?: true } | undefined>;
  /** Whether the session's Pickle is working now. */
  readRun(sessionId: string): Promise<PickleRunInfo | undefined>;
  /** The branch the folder is on (a local `git` read). */
  readBranch(cwd: string): Promise<string | undefined>;
  /** The open pull request of the folder's branch: the repository's own lookup (`gh pr list` and its selection). */
  findPullRequest(cwd: string, branch: string): Promise<PullRequestFound | undefined>;
  /** `owner/name` of the folder's repository, for a pull request named by number alone. */
  resolveRepo(cwd: string): Promise<string | undefined>;
  /**
   * Sends the text to the session's Pickle as a follow-up, waking its daemon when it sleeps. The reference rides beside the text so the
   * conversation can draw a short line instead of it. Rejects with the reason it was not delivered.
   */
  handOff(sessionId: string, text: string, reference: PickyGithubActivityReference): Promise<void>;
  /** Leaves a system line in the Pickle's conversation without starting a turn. */
  note(sessionId: string, note: SystemNote): Promise<void>;
  /** `gh` in the Pickle's folder, with the environment its own commands have. */
  runGh(cwd: string, args: readonly string[]): Promise<GhActionOutput>;
  now?: () => number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

export interface FollowClient {
  sendPullRequests(event: Omit<GithubPullRequestsUpdatedEvent, "id" | "protocolVersion" | "timestamp" | "type">): void;
  sendResponseStyles(event: StylesReply): void;
}

/** What `githubResponseStylesUpdated` carries, without the envelope. */
export type StylesReply = Omit<GithubResponseStylesUpdatedEvent, "id" | "protocolVersion" | "timestamp" | "type">;
/** What `githubResponsePreview` answers, without the envelope and the command's id. */
export type PreviewReply = Omit<GithubResponsePreviewEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;

/** The client that asked for a style change: its copy of the answer carries the command's id, and the style the command made or changed. */
interface StyleAsker {
  client: FollowClient;
  commandId: string;
  styleId?: string;
}

/** What the preview draws the header from when no PR is named: one review, three comments, a failing CI job. */
const EXAMPLE_HAND_OFF: HandOffInput = {
  repo: "owner/repo",
  number: 482,
  url: "https://github.com/owner/repo/pull/482",
  counts: { reviews: 1, comments: 3, ciFailures: 1, approvals: 0, ciPasses: 0, conflicts: 0 },
  actors: ["alice"],
  failingJob: "lint",
  unresolvedThreads: 2,
  trigger: "user",
};

/** What the popover's detail request answers, without the envelope. */
export type DetailReply = Omit<GithubPullRequestDetailEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;
export type ActionReply = Omit<GithubActionResultEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;

/** What a Pickle's `pr_follow` gets back. */
export interface FollowedPullRequest {
  repo: string;
  number: number;
  url: string;
  title: string;
  state: PrState;
  alreadyFollowing: boolean;
  /** The Pickle that followed it before, when the follow moved it here. */
  movedFrom?: string;
}

const IDLE_WAKE_MS = 60_000;
const MIN_WAKE_MS = 1_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A read of one PR also takes the PRs that are due within this long, so a batch is full rather than many small ones. */
const BATCH_SLACK_MS = 30_000;
/** A card reveal can advance a stale summary, never start a new polling cadence. */
const BADGE_FRESH_MS = 30_000;
/** Let GitHub publish the change and combine commands in the same burst. */
const COMMAND_SETTLE_MS = 1_500;
/** A lost terminal frame must not pin the old branch indefinitely. */
const MERGE_GUARD_MS = 10 * 60_000;

function targetsPr(hint: PrChangeHint, record: PrRef): boolean {
  return (!hint.repo || hint.repo.toLowerCase() === record.repo.toLowerCase()) && (!hint.number || hint.number === record.number);
}
/** Looking at the branches of the shown Pickles: how often. */
const LINK_INTERVAL_MS = 2 * 60_000;
/** A branch with no pull request is not asked about again for this long. */
const NO_PR_RECHECK_MS = 5 * 60_000;
/** How many hints of one session are remembered as acted on; older ones may act once more. */
const MAX_HINTS_PER_SESSION = 64;
const FAILURE_RETRY_MS = 60_000;
const HANDOFF_RETRY_MS = 60_000;
/** An open popover that never said it closed (its client crashed) stops counting after this long. */
const POPOVER_HINT_MS = 10 * 60_000;
/** A Pickle idle for this long after a hand-off has finished with it. */
const SETTLED_AFTER_MS = 60_000;
const SETTLE_CHECK_MS = 30_000;
/** A session file that cannot be read this many times in a row is a deleted session. */
const MISSING_STRIKES = 2;
/** Unchanged summaries are sent again at least this often, so the "last checked" time moves. */
const RESEND_UNCHANGED_MS = 60_000;
/** The watch looks at the active `gh` login this often at most (docs/github-connector-plan.md 4.5); the card's own refresh looks at it too. */
const ACCOUNT_RECHECK_MS = 15 * 60_000;
/**
 * While `gh` is not usable the loop looks at it again by itself, first after this long and then twice as long each time, up to
 * `ACCOUNT_RECHECK_MS`. One failed look (a network blip) would otherwise leave every PR unwatched until the user opens the card.
 */
const INACTIVE_RECHECK_FIRST_MS = 60_000;

interface CachedStatus {
  status: PullRequestStatus;
  retryPending?: true;
  checkedAtMs: number;
}

interface LinkCheck {
  checkedAtMs: number;
  /** The session's folder as last read, so a client's PR lookup in that folder can find the session. */
  cwd?: string;
  branch?: string;
  /** When the branch was last looked up on GitHub, and what it had. */
  lookedUpAtMs?: number;
}

export class GithubFollowService {
  private readonly clients = new Set<FollowClient>();
  private readonly tracked = new Map<FollowClient, Set<string>>();
  private readonly statuses = new Map<string, CachedStatus>();
  private readonly dueAtMs = new Map<string, number>();
  private readonly popovers = new Map<string, number>();
  private readonly commandDue = new Map<string, number>();
  private readonly merging = new Map<string, { sessionId: string; hints: PrChangeHint[]; until: number }>();
  private readonly linkChecks = new Map<string, LinkCheck>();
  /**
   * The branch each folder was on, for the link pass that is running. Pickles in one folder are on one branch, and asking costs
   * five git processes, so a folder is asked once a pass. Never kept for a later pass, and emptied when something asks for a look
   * while the pass runs (`kick`): a Pickle that just made a branch and its pull request is read as it is then.
   */
  private passBranches: Map<string, Promise<string | undefined>> | undefined;
  private readonly missingStrikes = new Map<string, number>();
  /** The hints of `pullRequestHinted` already acted on, per session. */
  private readonly hintsSeen = new Map<string, Set<string>>();
  private readonly handOffRetryAtMs = new Map<string, number>();
  private readonly lastSent = new Map<string, { json: string; checkedAtMs: number }>();
  private readonly dirty = new Set<string>();
  /** Pull requests the active account cannot see: kept with their last values, not read again until the account changes. */
  private readonly unreadable = new Set<string>();
  private readonly now: () => number;
  private revision = 0;
  private styleRevision = 0;
  private timer: NodeJS.Timeout | undefined;
  private passing = false;
  private rerun = false;
  private wakeAtMs: number | undefined;
  private feedDueAtMs = 0;
  private feedSince: string | undefined;
  private lastActive = false;
  private lastWatching = true;
  private lastLogin: string | undefined;
  private lastAccountCheckMs = 0;
  private inactiveRecheckAtMs: number | undefined;
  private inactiveRecheckGapMs = INACTIVE_RECHECK_FIRST_MS;
  private unsubscribe: (() => void) | undefined;
  private stopped = true;

  constructor(private readonly deps: FollowDeps) {
    this.now = deps.now ?? Date.now;
    this.lastAccountCheckMs = this.now();
  }

  // MARK: Lifecycle and clients

  /** Starts the loop: it follows the card's state (connected, the switch) and waits when there is nothing to do. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.lastWatching = this.deps.watchStore.read().enabled;
    this.lastActive = this.deps.connector.snapshot().state === "connected";
    this.lastLogin = this.deps.connector.snapshot().login;
    this.lastAccountCheckMs = this.now();
    this.unsubscribe = this.deps.connector.subscribe(() => this.connectorChanged());
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.clients.clear();
    this.tracked.clear();
  }

  /** A client registered `github`: it gets every session's pull requests now, and the changes after. */
  attach(client: FollowClient): void {
    this.clients.add(client);
    client.sendResponseStyles(this.stylesEvent());
    client.sendPullRequests({ revision: this.revision, full: true, watching: this.watching(), sessions: this.allEntries() });
  }

  detach(client: FollowClient): void {
    this.clients.delete(client);
    if (this.tracked.delete(client)) this.kick();
  }

  /** The sessions this client shows: their branches are looked at, and their pull requests followed. */
  trackSessions(client: FollowClient, sessionIds: readonly string[], language?: StyleLanguage, visibleSessionId?: string): void {
    if (language !== undefined && this.noteLanguage(language)) this.stylesChanged();
    const before = this.tracked.get(client) ?? new Set<string>();
    const tracked = new Set(sessionIds);
    this.tracked.set(client, tracked);
    let needsPass = before.size !== tracked.size;
    for (const sessionId of sessionIds) {
      // A session shown for the first time is looked at now; what was learned about its branch before is kept.
      const check = this.linkChecks.get(sessionId);
      if (before.has(sessionId)) continue;
      needsPass = true;
      if (check) this.linkChecks.set(sessionId, { ...check, checkedAtMs: 0 });
    }
    const advanced = visibleSessionId && tracked.has(visibleSessionId) && this.advanceVisibleBadge(visibleSessionId);
    if (!visibleSessionId || needsPass || advanced) this.kick();
  }

  // Only advance the existing automatic batch. A card is not an open popover and must not
  // bypass a failed read's retry time, spend the user reserve or mark activity as seen.
  private advanceVisibleBadge(sessionId: string): boolean {
    if (!this.active() || this.deps.queue.throttle().mode !== "normal") return false;
    const now = this.now();
    let advanced = false;
    for (const record of this.deps.store.listFollowed()) {
      if (record.sessionId !== sessionId || record.state !== "open") continue;
      const key = prKey(record);
      const cached = this.statuses.get(key);
      if (!cached || cached.retryPending || this.unreadable.has(key) || now - cached.checkedAtMs < BADGE_FRESH_MS) continue;
      this.dueAtMs.set(key, 0);
      advanced = true;
    }
    return advanced;
  }

  private connectorChanged(): void {
    const snapshot = this.deps.connector.snapshot();
    const active = snapshot.state === "connected";
    const watching = this.watching();
    const accountChanged = snapshot.login !== undefined && this.lastLogin !== undefined && snapshot.login.toLowerCase() !== this.lastLogin.toLowerCase();
    if (snapshot.login !== undefined) this.lastLogin = snapshot.login;
    if (accountChanged) this.restartForAccount();
    if (active === this.lastActive && watching === this.lastWatching) {
      if (accountChanged) this.kick();
      return;
    }
    const switched = watching !== this.lastWatching;
    this.lastActive = active;
    this.lastWatching = watching;
    // The switch hides or shows the new activity of every summary.
    if (switched) this.emitAll();
    this.kick();
  }

  /**
   * Another `gh` account is active: what the old one could not see may be visible now, and the notification feed is the new
   * account's own. Every followed PR is read again at once and the list stays (docs/github-connector-plan.md 4.5).
   */
  private restartForAccount(): void {
    this.unreadable.clear();
    this.feedSince = undefined;
    this.feedDueAtMs = 0;
    for (const record of this.deps.store.listFollowed()) this.dueAtMs.set(prKey(record), 0);
    this.log("github account changed");
    this.emitAll();
  }

  /** Looks at the active login again when it was not looked at for a while: a change shows through `connectorChanged`. */
  private async recheckAccount(): Promise<void> {
    if (!this.deps.connector.refresh) return;
    const nowMs = this.now();
    if (this.deps.store.listFollowed().length === 0) {
      // Nothing is watched, so there is nothing a changed account would change: the first look comes 15 minutes after the first PR.
      this.lastAccountCheckMs = nowMs;
      return;
    }
    if (nowMs - this.lastAccountCheckMs < ACCOUNT_RECHECK_MS) {
      this.wakeAt(this.lastAccountCheckMs + ACCOUNT_RECHECK_MS);
      return;
    }
    this.lastAccountCheckMs = nowMs;
    this.wakeAt(nowMs + ACCOUNT_RECHECK_MS);
    await this.deps.connector.refresh().catch((error: unknown) => this.log("github account recheck failed", { error: message(error) }));
  }

  /** `gh` is not usable: looks at it again on a growing gap while there is something to watch (see `INACTIVE_RECHECK_FIRST_MS`). */
  private async recheckWhileInactive(): Promise<void> {
    if (!this.deps.connector.refresh) return;
    const state = this.deps.connector.snapshot().state;
    // The first look, a download, and a login each end with a look of their own.
    if (state === "checking" || state === "installing" || state === "signingIn") return;
    if (this.sessionsToLook().size === 0) return;
    const nowMs = this.now();
    this.inactiveRecheckAtMs ??= nowMs + this.inactiveRecheckGapMs;
    if (nowMs < this.inactiveRecheckAtMs) {
      this.wakeAt(this.inactiveRecheckAtMs);
      return;
    }
    this.inactiveRecheckGapMs = Math.min(this.inactiveRecheckGapMs * 2, ACCOUNT_RECHECK_MS);
    this.inactiveRecheckAtMs = nowMs + this.inactiveRecheckGapMs;
    this.wakeAt(this.inactiveRecheckAtMs);
    // This look also stands for the account recheck, so the first pass after it works does not look again at once.
    this.lastAccountCheckMs = nowMs;
    await this.deps.connector.refresh().catch((error: unknown) => this.log("github recheck while not connected failed", { error: message(error) }));
  }

  private watching(): boolean {
    return this.deps.watchStore.read().enabled;
  }

  private active(): boolean {
    return this.deps.connector.snapshot().state === "connected";
  }

  // MARK: The loop

  /** Runs a pass soon (a command arrived, a state changed); passes never overlap. */
  kick(): void {
    // Whatever asked for a look may have changed a branch: the pass that is running reads again from here on.
    this.passBranches?.clear();
    if (this.stopped) return;
    if (this.passing) {
      this.rerun = true;
      return;
    }
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.pass(), Math.min(Math.max(delayMs, 0), MAX_TIMER_MS));
    this.timer.unref?.();
  }

  private wakeAt(atMs: number): void {
    this.wakeAtMs = this.wakeAtMs === undefined ? atMs : Math.min(this.wakeAtMs, atMs);
  }

  /** One round of everything that is due now. Exposed so a test steps the clock and calls it. */
  async pass(): Promise<void> {
    if (this.passing) {
      this.rerun = true;
      return;
    }
    this.passing = true;
    this.wakeAtMs = undefined;
    try {
      if (this.active()) {
        this.inactiveRecheckAtMs = undefined;
        this.inactiveRecheckGapMs = INACTIVE_RECHECK_FIRST_MS;
        this.forgetIdleSessions();
        await this.recheckAccount();
        const throttle = this.deps.queue.throttle();
        // While the request limit says stop, nothing automatic goes to GitHub: a branch lookup is a `gh pr list`, so it waits too.
        if (throttle.mode !== "stopped") await this.linkPass();
        const cadence = cadenceFor(throttle.mode);
        if (cadence.automaticReads) {
          await this.feedPass(cadence);
          await this.readPass(cadence);
        } else {
          this.wakeAt(throttle.untilMs ?? this.now() + IDLE_WAKE_MS);
        }
        await this.settlePass();
        await this.handOffPass();
      } else {
        await this.recheckWhileInactive();
      }
    } catch (error) {
      this.log("github follow pass failed", { error: message(error) });
    } finally {
      this.passing = false;
      this.flush();
      if (!this.stopped) {
        const wait = this.rerun ? 0 : this.wakeAtMs === undefined ? IDLE_WAKE_MS : Math.max(this.wakeAtMs - this.now(), MIN_WAKE_MS);
        this.rerun = false;
        this.schedule(wait);
      }
    }
  }

  // MARK: Linking

  private sessionsToLook(): Set<string> {
    const ids = new Set<string>();
    for (const sessions of this.tracked.values()) for (const id of sessions) ids.add(id);
    for (const record of this.deps.store.listFollowed()) ids.add(record.sessionId);
    return ids;
  }

  private async linkPass(): Promise<void> {
    const nowMs = this.now();
    this.passBranches = new Map();
    try {
      for (const sessionId of this.sessionsToLook()) {
        const check = this.linkChecks.get(sessionId);
        if (check && nowMs - check.checkedAtMs < LINK_INTERVAL_MS) {
          this.wakeAt(check.checkedAtMs + LINK_INTERVAL_MS);
          continue;
        }
        try {
          await this.linkSession(sessionId, check, nowMs);
        } catch (error) {
          this.log("github link failed", { sessionId, error: message(error) });
          this.linkChecks.set(sessionId, { ...check, checkedAtMs: nowMs });
        }
      }
    } finally {
      this.passBranches = undefined;
    }
  }

  private readBranchOncePerPass(cwd: string): Promise<string | undefined> {
    const branches = this.passBranches;
    if (!branches) return this.deps.readBranch(cwd);
    const known = branches.get(cwd);
    if (known) return known;
    const asked = this.deps.readBranch(cwd);
    branches.set(cwd, asked);
    // A failed read (the worker died) is not shared: the next Pickle of the folder asks again, as each did before.
    asked.catch(() => {
      if (branches.get(cwd) === asked) branches.delete(cwd);
    });
    return asked;
  }

  /**
   * `nowMs` is when the pass began, the time every Pickle looked at in it is noted with. Noted with its own time, each came due a
   * moment after the one before it and got a pass, and so a branch read, of its own on the next round.
   */
  private async linkSession(sessionId: string, check: LinkCheck | undefined, nowMs: number): Promise<void> {
    const next: LinkCheck = { ...check, checkedAtMs: nowMs };
    this.linkChecks.set(sessionId, next);
    const info = await this.deps.readSession(sessionId);
    if (!info) {
      const strikes = (this.missingStrikes.get(sessionId) ?? 0) + 1;
      this.missingStrikes.set(sessionId, strikes);
      if (strikes >= MISSING_STRIKES) this.endFollowing(sessionId, false);
      return;
    }
    this.missingStrikes.delete(sessionId);
    if (info.archived) {
      // Archiving a Pickle ends its following, and unarchiving does not bring it back (docs/github-connector-plan.md 5.1).
      this.endFollowing(sessionId, true);
      return;
    }
    if (!info.cwd || !this.isTracked(sessionId)) return;
    next.cwd = info.cwd;
    const branch = await this.readBranchOncePerPass(info.cwd);
    next.branch = branch;
    this.dropOtherBranchRows(sessionId, branch);
    if (branch === undefined || branch === "" || branch === "HEAD") return;
    // With the card's "PR 지켜보기" switch off nothing new is followed by itself; the cleanup above still runs. Nothing is noted as
    // looked up, so turning the switch on looks at the branch on the next round.
    if (!this.watching()) return;
    if (this.deps.store.listFollowed().some((record) => record.sessionId === sessionId && record.state === "open")) return;
    if (check?.lookedUpAtMs !== undefined && check.branch === branch && nowMs - check.lookedUpAtMs < NO_PR_RECHECK_MS) return;
    next.lookedUpAtMs = nowMs;
    await this.linkBranchPullRequest(sessionId, info.cwd, branch);
  }

  /**
   * A client's PR badge lookup (the same `gh pr list` as `linkBranchPullRequest`) found an open pull request on `branch` in `cwd`.
   * A shown session in that folder is looked at on the next pass instead of its next round, which would otherwise come up to
   * `LINK_INTERVAL_MS` later, plus `NO_PR_RECHECK_MS` when the branch had no PR the last time it was looked up. Without this the
   * badge shows the PR minutes before the chip gets its reviews and CI.
   *
   * Nothing is looked at again for a PR that is followed already (by any session), one the session unlinked, or a session that
   * follows an open PR of this branch, so a badge that keeps asking does not keep `gh` busy.
   */
  pullRequestSeen(cwd: string, branch: string, ref: PrRef): void {
    if (!this.watching() || this.deps.store.getFollowed(ref)) return;
    const followed = this.deps.store.listFollowed();
    let due = false;
    for (const [sessionId, check] of this.linkChecks) {
      if (check.cwd !== cwd || !this.isTracked(sessionId) || this.deps.store.isUnlinked(sessionId, ref)) continue;
      if (followed.some((record) => record.sessionId === sessionId && record.state === "open" && (record.branch === undefined || record.branch === branch))) continue;
      const { lookedUpAtMs: _lookedUp, ...rest } = check;
      this.linkChecks.set(sessionId, { ...rest, checkedAtMs: 0 });
      due = true;
    }
    if (due) this.kick();
  }

  /** A projection frame the Host relayed to a client: a Pickle that just opened a pull request gets its badge and chip on the next pass. */
  projectionSeen(sessionId: string, frame: Record<string, unknown>): void {
    this.pullRequestHinted(sessionId, pullRequestHints(frame));
    const { changes, merges } = prChangeHints(frame);
    for (const [call, hints] of merges) {
      const key = `${sessionId}\0${call}`;
      if (!hints) this.merging.delete(key);
      else if (this.isTracked(sessionId)) this.merging.set(key, { sessionId, hints, until: this.now() + MERGE_GUARD_MS });
    }
    if (changes.length) this.scheduleCommandReads(sessionId, changes);
  }

  private scheduleCommandReads(sessionId: string, changes: PrChangeHint[]): void {
    if (!this.isTracked(sessionId) || !this.watching()) return;
    const fresh = this.rememberHints(sessionId, changes.map((change) => change.key));
    if (!fresh.size || !this.active() || this.deps.queue.throttle().mode !== "normal") return;
    const now = this.now();
    let scheduled = false;
    for (const record of this.deps.store.listFollowed()) {
      if (record.sessionId !== sessionId || (record.state !== "open" && (record.followUntilMs ?? 0) <= now)) continue;
      const key = prKey(record);
      if (this.unreadable.has(key) || this.statuses.get(key)?.retryPending) continue;
      if (!changes.some((hint) => fresh.has(hint.key) && (hint.reopen ? record.state === "closed" : record.state === "open")
        && targetsPr(hint, record))) continue;
      this.commandDue.set(key, now + COMMAND_SETTLE_MS);
      scheduled = true;
    }
    if (scheduled) this.kick();
  }

  /**
   * A Pickle's own work suggests it opened a pull request (`pullRequestHints`: a finished `gh pr create`, a pull request link in a
   * tool result or an artifact). Its branch is looked at on the next pass instead of its next round, which would otherwise come up
   * to `LINK_INTERVAL_MS` later, plus `NO_PR_RECHECK_MS` when the branch had no PR when it was last looked up. Without this the
   * badge and the chip show the PR minutes after the Pickle made it.
   *
   * Each hint acts once per session, so a Pickle that prints the same link again and again does not keep `gh` busy. A session that
   * follows an open PR already is looked at all the same: `linkSession` stops before asking GitHub.
   */
  pullRequestHinted(sessionId: string, hints: readonly string[]): void {
    if (hints.length === 0 || !this.watching() || !this.isTracked(sessionId)) return;
    if (!this.rememberHints(sessionId, hints).size) return;
    const { lookedUpAtMs: _lookedUp, ...rest } = this.linkChecks.get(sessionId) ?? {};
    this.linkChecks.set(sessionId, { ...rest, checkedAtMs: 0 });
    this.kick();
  }

  private rememberHints(sessionId: string, hints: readonly string[]): Set<string> {
    const seen = this.hintsSeen.get(sessionId) ?? new Set<string>();
    const fresh = new Set(hints.filter((hint) => !seen.has(hint)));
    for (const hint of fresh) seen.add(hint);
    for (const hint of seen) {
      if (seen.size <= MAX_HINTS_PER_SESSION) break;
      seen.delete(hint);
    }
    this.hintsSeen.set(sessionId, seen);
    return fresh;
  }

  /** A branch change makes the old branch's open PR no longer this Pickle's. A merged or closed one keeps its 14 days. */
  private dropOtherBranchRows(sessionId: string, branch: string | undefined): void {
    if (branch === undefined) return;
    for (const row of this.deps.store.listFollowed()) {
      if (row.sessionId !== sessionId || row.origin !== "auto" || row.state !== "open" || row.branch === undefined || row.branch === branch) continue;
      // `gh pr merge` can switch branches before this pass. Read the old PR once before dropping it.
      if (this.commandDue.has(prKey(row)) || [...this.merging.values()].some((merge) =>
        merge.sessionId === sessionId && merge.until > this.now() && merge.hints.some((hint) => targetsPr(hint, row)))) continue;
      this.deps.store.removeFollowed(row);
      this.forgetPullRequest(row);
      this.dirty.add(sessionId);
    }
  }

  private async linkBranchPullRequest(sessionId: string, cwd: string, branch: string): Promise<void> {
    const found = await this.deps.findPullRequest(cwd, branch);
    if (!found || found.state !== "open" || !splitRepo(found.repo)) return;
    // One PR, one Pickle: a link made by itself never takes a PR from another, and never brings back one the user unlinked.
    if (this.deps.store.isUnlinked(sessionId, found) || this.deps.store.getFollowed(found)) return;
    this.deps.store.saveFollowed(newFollowedRecord({ repo: found.repo, number: found.number, sessionId, origin: "auto", branch, nowMs: this.now() }));
    this.dueAtMs.set(prKey(found), 0);
    this.dirty.add(sessionId);
  }

  /** Drops what the service holds in memory for a PR that is no longer followed. */
  private forgetPullRequest(ref: PrRef): void {
    const key = prKey(ref);
    this.statuses.delete(key);
    this.commandDue.delete(key);
    this.dueAtMs.delete(key);
    this.popovers.delete(key);
    this.handOffRetryAtMs.delete(key);
    this.unreadable.delete(key);
  }

  /** What was learned about the branches of sessions nobody shows and that follow nothing is dropped once it is too old to use. */
  private forgetIdleSessions(): void {
    const nowMs = this.now();
    const live = this.sessionsToLook();
    for (const [sessionId, check] of this.linkChecks) {
      if (live.has(sessionId) || nowMs - (check.lookedUpAtMs ?? check.checkedAtMs) < NO_PR_RECHECK_MS) continue;
      this.linkChecks.delete(sessionId);
      this.missingStrikes.delete(sessionId);
    }
    for (const sessionId of this.hintsSeen.keys()) if (!live.has(sessionId)) this.hintsSeen.delete(sessionId);
    for (const [key, until] of this.popovers) if (until <= nowMs) this.popovers.delete(key);
    for (const [key, merge] of this.merging) if (merge.until <= nowMs || !live.has(merge.sessionId)) this.merging.delete(key);
  }

  private isTracked(sessionId: string): boolean {
    for (const sessions of this.tracked.values()) if (sessions.has(sessionId)) return true;
    return false;
  }

  /** The Pickle was archived or deleted: what it followed stops. An archived Pickle's PRs are remembered as unlinked so unarchiving does not revive them. */
  private endFollowing(sessionId: string, remember: boolean): void {
    const nowMs = this.now();
    for (const record of this.deps.store.listFollowed().filter((entry) => entry.sessionId === sessionId)) {
      this.deps.store.removeFollowed(record);
      if (remember) this.deps.store.addUnlinked({ sessionId, repo: record.repo, number: record.number, unlinkedAtMs: nowMs, ...titleOf(this.statuses.get(prKey(record))) });
      this.forgetPullRequest(record);
      this.dirty.add(sessionId);
    }
    // A session a client still shows is looked at again with its next round; one nobody shows is forgotten.
    if (!this.isTracked(sessionId)) {
      this.linkChecks.delete(sessionId);
      this.missingStrikes.delete(sessionId);
    }
    // The clients must hear that it follows nothing now; `flush` forgets what it sent once that empty entry has gone out.
    this.dirty.add(sessionId);
  }

  // MARK: The notification feed

  private async feedPass(cadence: WatchCadence): Promise<void> {
    if (!this.watching() || !cadence.notificationFeed) return;
    const nowMs = this.now();
    if (!this.deps.store.listFollowed().some((record) => record.state === "open")) return;
    if (nowMs < this.feedDueAtMs) {
      this.wakeAt(this.feedDueAtMs);
      return;
    }
    const watch = this.deps.watchStore.read();
    const headers: Record<string, string> = watch.lastModified ? { "If-Modified-Since": watch.lastModified } : {};
    const since = this.feedSince;
    const path = since ? `/notifications?since=${encodeURIComponent(since)}` : "/notifications";
    try {
      const response = await this.deps.queue.rest(path, { headers, key: "notifications" });
      if (response.status === 304 || response.ok) {
        if (response.ok) this.markNotified(response.body);
        this.feedSince = new Date(nowMs).toISOString();
        const lastModified = response.headers["last-modified"];
        this.deps.watchStore.update({ ...(lastModified ? { lastModified } : {}), lastSuccessAtMs: nowMs, consecutiveFailures: 0 });
        const seconds = Number(response.headers["x-poll-interval"]);
        this.feedDueAtMs = nowMs + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000);
      } else {
        this.feedFailed(response.status);
      }
    } catch (error) {
      this.feedFailedWith(error);
    }
    this.wakeAt(this.feedDueAtMs);
  }

  private feedFailed(status: number): void {
    this.log("github notifications unavailable", { status });
    const failures = this.deps.watchStore.read().consecutiveFailures + 1;
    this.deps.watchStore.update({ consecutiveFailures: failures });
    this.feedDueAtMs = this.now() + Math.min(FAILURE_RETRY_MS * 2 ** Math.min(failures - 1, 4), 15 * 60_000);
  }

  private feedFailedWith(error: unknown): void {
    if (error instanceof GithubReadError && error.untilMs !== undefined && (error.kind === "rateLimited" || error.kind === "deferred")) {
      this.feedDueAtMs = error.untilMs;
      return;
    }
    this.feedFailed(0);
  }

  /** The PRs the feed named are read now: a new review or comment arrives faster than the 5 minute round. */
  private markNotified(body: string): void {
    let items: unknown;
    try {
      items = JSON.parse(body);
    } catch {
      return;
    }
    if (!Array.isArray(items)) return;
    const nowMs = this.now();
    for (const item of items as Array<{ subject?: { type?: unknown; url?: unknown } }>) {
      if (item?.subject?.type !== "PullRequest" || typeof item.subject.url !== "string") continue;
      const match = /\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(item.subject.url);
      if (!match) continue;
      const ref: PrRef = { repo: match[1] as string, number: Number(match[2]) };
      if (this.deps.store.getFollowed(ref)) this.dueAtMs.set(prKey(ref), nowMs);
    }
  }

  // MARK: Reading the pull requests

  private intervalFor(record: FollowedPrRecord, status: PullRequestStatus | undefined, cadence: WatchCadence): number {
    const key = prKey(record);
    const popoverUntil = this.popovers.get(key);
    if (popoverUntil !== undefined && popoverUntil > this.now()) return cadence.detailOpenMs;
    if (status?.state === "open" && status.ci.state === "running") return cadence.ciRunningMs;
    return cadence.fullBatchMs;
  }

  // A read already in flight when the command finishes must not overwrite its follow-up.
  // Keep the deadline separate, and fold any other automatic read into the same request.
  private settleCommands(nowMs: number): void {
    if (!this.commandDue.size) return;
    const normal = this.deps.queue.throttle().mode === "normal";
    for (const [key, at] of this.commandDue) {
      if (!normal || this.statuses.get(key)?.retryPending || this.unreadable.has(key)) {
        this.commandDue.delete(key);
      } else if (at <= nowMs) {
        this.commandDue.delete(key);
        this.dueAtMs.set(key, 0);
      } else {
        this.wakeAt(at);
      }
    }
  }

  private async readPass(cadence: WatchCadence): Promise<void> {
    const nowMs = this.now();
    this.settleCommands(nowMs);
    const records = this.deps.store
      .listFollowed()
      .filter((record) => (record.state === "open" || (record.followUntilMs ?? 0) > nowMs) && !this.unreadable.has(prKey(record)) && !this.commandDue.has(prKey(record)));
    const due = records.filter((record) => (this.dueAtMs.get(prKey(record)) ?? 0) <= nowMs);
    if (due.length > 0) {
      const slack = records.filter((record) => !due.includes(record) && !this.statuses.get(prKey(record))?.retryPending && (this.dueAtMs.get(prKey(record)) ?? 0) <= nowMs + BATCH_SLACK_MS);
      await this.readBatches([...due, ...slack], "automatic", cadence);
    }
    for (const record of records) this.wakeAt(this.dueAtMs.get(prKey(record)) ?? nowMs + IDLE_WAKE_MS);
  }

  /** Reads the PRs in groups of up to 30. A failed group is tried again later; the others go on. */
  private async readBatches(records: readonly FollowedPrRecord[], priority: ReadPriority, cadence: WatchCadence): Promise<boolean> {
    let ok = true;
    for (let start = 0; start < records.length; start += MAX_BATCH) {
      const group = records.slice(start, start + MAX_BATCH);
      if (!(await this.readGroup(group, priority, cadence))) ok = false;
    }
    return ok;
  }

  private async readGroup(group: readonly FollowedPrRecord[], priority: ReadPriority, cadence: WatchCadence): Promise<boolean> {
    const { query, aliases } = buildStatusQuery(group);
    const nowMs = this.now();
    if (aliases.length === 0) {
      for (const record of group) this.dueAtMs.set(prKey(record), nowMs + cadence.fullBatchMs);
      return true;
    }
    let read: GraphqlRead;
    try {
      read = await this.deps.queue.graphql(query, {}, { priority, key: `status:${aliases.map((entry) => prKey(entry.ref)).sort().join(",")}` });
    } catch (error) {
      this.readFailed(group, error);
      return false;
    }
    if (read.data === undefined || read.data === null) {
      this.readFailed(group, new Error(read.errors?.[0]?.message ?? `GitHub answered ${read.status} without data.`));
      return false;
    }
    const { statuses, missing, unseen } = parseStatusBatch(read.data, aliases, read.errors);
    for (const record of group) {
      const status = statuses.get(prKey(record));
      if (status) await this.applyStatus(record, status, cadence);
    }
    for (const ref of missing) {
      if (unseen.some((entry) => prKey(entry) === prKey(ref))) {
        // GitHub says there is no such pull request for this account: it is shown as one the account cannot see, and left alone.
        this.markUnreadable(ref);
        continue;
      }
      // An answer that could not be read: it is tried again with the next round.
      this.deferRead(ref, this.now() + cadence.fullBatchMs);
      this.log("github pull request not readable", { repo: ref.repo, number: ref.number });
    }
    return true;
  }

  private markUnreadable(ref: PrRef): void {
    const record = this.deps.store.getFollowed(ref);
    if (!record) return;
    const key = prKey(record);
    this.unreadable.add(key);
    this.dueAtMs.delete(key);
    this.popovers.delete(key);
    this.dirty.add(record.sessionId);
    this.log("github pull request not visible to this account", { repo: record.repo, number: record.number });
  }

  private readFailed(group: readonly FollowedPrRecord[], error: unknown): void {
    const nowMs = this.now();
    const until = error instanceof GithubReadError && error.untilMs !== undefined && (error.kind === "rateLimited" || error.kind === "deferred") ? error.untilMs : nowMs + FAILURE_RETRY_MS;
    if (!(error instanceof GithubReadError) || error.kind === "failed") this.log("github read failed", { error: message(error) });
    for (const record of group) this.deferRead(record, until);
  }

  private deferRead(ref: PrRef, until: number): void {
    const key = prKey(ref);
    const cached = this.statuses.get(key);
    if (cached) cached.retryPending = true;
    this.dueAtMs.set(key, until);
  }

  /**
   * Folds a read status into the record: state, new activity, guard counters. Saves it, remembers the status, and notes the session
   * for sending. The record is the stored one of now, not the one the read started with: GitHub took a while to answer, and a PR
   * unlinked meanwhile must not come back with the answer.
   */
  private async applyStatus(read: PrRef, status: PullRequestStatus, cadence: WatchCadence): Promise<void> {
    const nowMs = this.now();
    const record = this.deps.store.getFollowed(read);
    if (!record) return;
    const key = prKey(record);
    const watch = this.deps.watchStore.read();
    const before = JSON.stringify(record);
    const observed = observe(record, status, { nowMs, watchLogin: watch.login, prAuthorLogin: status.authorLogin, watching: watch.enabled });
    const { changed } = observed;
    const next = { ...observed.record, lastTitle: status.title, lastUrl: status.url };
    if (changed || JSON.stringify(next) !== before) this.deps.store.saveFollowed(next);
    this.statuses.set(key, { status, checkedAtMs: nowMs });
    this.unreadable.delete(key);
    this.dueAtMs.set(key, nowMs + this.intervalFor(next, status, cadence));
    this.dirty.add(next.sessionId);
  }

  // MARK: Hand-offs and settling

  /**
   * A delivery waits for the Pickle's daemon (seconds, when it has to wake), and the user's commands run meanwhile. So every PR is
   * decided on its stored record of that moment, not on the list read before the first delivery, and the result is written onto the
   * record as it is after the delivery: a PR switched off, handed over by the user, or unlinked in between is left as the user put it.
   */
  private async handOffPass(): Promise<void> {
    for (const listed of this.deps.store.listFollowed()) {
      const record = this.deps.store.getFollowed(listed);
      if (!record || this.unreadable.has(prKey(record))) continue;
      const nowMs = this.now();
      const retryAt = this.handOffRetryAtMs.get(prKey(record));
      if (retryAt !== undefined && retryAt > nowMs) {
        this.wakeAt(retryAt);
        continue;
      }
      const decision = decideAutoHandOff(record, { nowMs, watching: this.watching() });
      if (decision.kind === "wait") this.wakeAt(decision.untilMs);
      else if (decision.kind === "pause") {
        this.deps.store.saveFollowed(paused(record));
        this.dirty.add(record.sessionId);
        this.log("github auto-management paused", { repo: record.repo, number: record.number });
      } else if (decision.kind === "send") {
        try {
          const style = await this.deliver(record, decision.counts, "autoManage");
          this.handOffRetryAtMs.delete(prKey(record));
          const delivered = this.stillFollowedBy(record.sessionId, record);
          if (delivered) this.deps.store.saveFollowed(seenByPickle(afterAutoHandOff(delivered, this.now(), handedStyleOf(style)), this.statuses.get(prKey(delivered))?.status));
          this.dirty.add(record.sessionId);
        } catch (error) {
          this.log("github hand-off failed", { repo: record.repo, number: record.number, error: message(error) });
          const failedAtMs = this.now();
          this.handOffRetryAtMs.set(prKey(record), failedAtMs + HANDOFF_RETRY_MS);
          this.wakeAt(failedAtMs + HANDOFF_RETRY_MS);
        }
      }
    }
  }

  /** The PR's stored record of now, when this session still follows it: what is written after something was waited for starts from it. */
  private stillFollowedBy(sessionId: string, ref: PrRef): FollowedPrRecord | undefined {
    const record = this.deps.store.getFollowed(ref);
    return record?.sessionId === sessionId ? record : undefined;
  }

  /** What the message of a hand-off is made from, for the PR's real values. */
  private handOffInput(record: FollowedPrRecord, counts: ReturnType<typeof allCounts>, trigger: HandOffTrigger): HandOffInput {
    const status = this.statuses.get(prKey(record))?.status;
    const activity = record.activity;
    return {
      repo: record.repo,
      number: record.number,
      url: status?.url ?? `https://github.com/${record.repo}/pull/${record.number}`,
      counts,
      actors: activity?.actors ?? [],
      approvers: activity?.approvers ?? [],
      ...(status?.baseRef ? { baseRef: status.baseRef } : {}),
      failingJob: activity?.failingJob,
      unresolvedThreads: status?.threads.unresolved,
      trigger,
    };
  }

  /**
   * Which instruction a hand-off sends, and the note after it. A one-off instruction replaces everything and carries no note.
   * Otherwise the style is the one named, or the PR's own, or the default; the PR's note follows the style's instruction.
   */
  private instructionFor(record: FollowedPrRecord | undefined, styles: readonly ResponseStyle[], choice: { styleId?: string | undefined; instruction?: string | undefined }): { style?: ResponseStyle; instruction: string; note?: string } {
    if (choice.instruction !== undefined) return { instruction: choice.instruction };
    const style = choice.styleId === undefined ? styleOrDefault(styles, record?.responseStyleId) : this.requireStyle(styles, choice.styleId);
    return { style, instruction: style.instruction, ...(record?.note === undefined ? {} : { note: record.note }) };
  }

  private requireStyle(styles: readonly ResponseStyle[], styleId: string): ResponseStyle {
    const style = styles.find((entry) => entry.id === styleId);
    if (!style) throw new GithubConnectorError("githubStyleNotFound", `There is no response style ${styleId}.`);
    return style;
  }

  /** Sends the PR's activity to its Pickle. Returns the style it used, none for a one-off instruction. */
  private async deliver(record: FollowedPrRecord, counts: ReturnType<typeof allCounts>, trigger: HandOffTrigger, choice: { styleId?: string; instruction?: string } = {}): Promise<ResponseStyle | undefined> {
    const input = this.handOffInput(record, counts, trigger);
    const chosen = this.instructionFor(record, this.styleList(), choice);
    const text = joinHandOff({ context: buildHandOffContext(input, this.language()), instruction: chosen.instruction, ...(chosen.note === undefined ? {} : { note: chosen.note }) });
    await this.deps.handOff(record.sessionId, text, buildHandOffReference(input));
    return chosen.style;
  }

  /** Ends what is over: a merged PR's 14 days, and the "Pickle is responding" mark once the Pickle has been quiet for a minute. */
  private async settlePass(): Promise<void> {
    const nowMs = this.now();
    for (const listed of this.deps.store.listFollowed()) {
      // Reading a Pickle's run is waited for: each PR is looked at as it is stored then, before and after (see `handOffPass`).
      const before = this.deps.store.getFollowed(listed);
      if (!before) continue;
      if (before.state !== "open" && before.followUntilMs !== undefined && nowMs >= before.followUntilMs) {
        this.deps.store.removeFollowed(before);
        this.forgetPullRequest(before);
        this.dirty.add(before.sessionId);
        continue;
      }
      if (!before.activity || before.activity.handling === "none") continue;
      const run = await this.deps.readRun(before.sessionId).catch(() => undefined);
      if (run?.running) {
        this.wakeAt(nowMs + SETTLE_CHECK_MS);
        continue;
      }
      const record = this.stillFollowedBy(before.sessionId, before);
      if (!record) continue;
      const settled = afterPickleSettled(record, nowMs, SETTLED_AFTER_MS);
      if (settled !== record) {
        this.deps.store.saveFollowed(settled);
        this.dirty.add(record.sessionId);
      } else {
        this.wakeAt(nowMs + SETTLE_CHECK_MS);
      }
    }
  }

  // MARK: Commands from clients

  private requireFollowed(sessionId: string, ref: PrRef): FollowedPrRecord {
    const record = this.deps.store.getFollowed(ref);
    if (!record || record.sessionId !== sessionId) throw new GithubConnectorError("githubNotFound", `Session ${sessionId} does not watch ${ref.repo}#${ref.number}.`);
    return record;
  }

  /** `on` absent keeps the switch and the pause as they are: a style or a note changes on its own, and only an explicit `true` ends a pause. */
  setAutoManage(sessionId: string, ref: PrRef, on: boolean | undefined, change: { mode?: "ask" | "act" | undefined; styleId?: string | undefined; note?: string | undefined } = {}): void {
    const record = this.requireFollowed(sessionId, ref);
    if (on && !this.watching()) throw new GithubConnectorError("githubInvalid", "Watch PRs is switched off in the GitHub card.");
    if (on && record.state !== "open") throw new GithubConnectorError("githubInvalid", "Auto-management ends when the pull request is merged or closed.");
    // The style wins over the legacy mode of a client that has no styles; either must name a style that exists.
    const styleId = change.styleId ?? change.mode;
    if (styleId !== undefined) this.requireStyle(this.styleList(), styleId);
    const note = change.note === undefined ? undefined : invalidAsRefusal(() => cleanNote(change.note as string) ?? "");
    const next = withAutoManage(record, on, { styleId, note });
    // Turning it on hands over what stands on the PR now (an approval, a finished CI result), from the last read of it.
    const status = this.statuses.get(prKey(record))?.status;
    const standing = turnsAutoManageOn(record, on) ? raiseStanding(next, status, { nowMs: this.now(), watchLogin: this.deps.watchStore.read().login, prAuthorLogin: status?.authorLogin, watching: true }) : next;
    this.deps.store.saveFollowed(standing);
    this.handOffRetryAtMs.delete(prKey(record));
    this.dirty.add(sessionId);
    this.flush();
    this.kick();
  }

  unlink(sessionId: string, ref: PrRef): void {
    const record = this.requireFollowed(sessionId, ref);
    this.deps.store.removeFollowed(record);
    this.deps.store.addUnlinked({ sessionId, repo: record.repo, number: record.number, unlinkedAtMs: this.now(), ...titleOf(this.statuses.get(prKey(record))) });
    this.forgetPullRequest(record);
    this.dirty.add(sessionId);
    this.flush();
  }

  /** "다시 연결": the PR is followed again by this session. The unlinked row stays until that worked, so a refusal keeps it. */
  async relink(sessionId: string, ref: PrRef): Promise<void> {
    await this.follow(sessionId, { ...ref }, false);
  }

  async handOff(sessionId: string, ref: PrRef, choice: { styleId?: string | undefined; instruction?: string | undefined } = {}): Promise<void> {
    const record = this.requireFollowed(sessionId, ref);
    const counts = allCounts(record);
    if (!record.activity || totalOf(counts) === 0) throw new GithubConnectorError("githubInvalid", "There is nothing new to hand over.");
    if (choice.styleId !== undefined && choice.instruction !== undefined) throw new GithubConnectorError("githubInvalid", "Name a style or write an instruction, not both.");
    const instruction = choice.instruction === undefined ? undefined : invalidAsRefusal(() => cleanInstruction(choice.instruction as string));
    try {
      await this.deliver(record, counts, "user", { ...(choice.styleId === undefined ? {} : { styleId: choice.styleId }), ...(instruction === undefined ? {} : { instruction }) });
    } catch (error) {
      if (error instanceof GithubConnectorError) throw error;
      throw new GithubConnectorError("githubUnavailable", `The Pickle could not be reached: ${message(error)}`);
    }
    // The delivery was waited for: what the user changed meanwhile (the auto switch, an unlink) stays as they put it.
    const delivered = this.stillFollowedBy(sessionId, record);
    if (delivered) this.deps.store.saveFollowed(seenByPickle(afterUserLooked(delivered, this.now()), this.statuses.get(prKey(delivered))?.status));
    this.dirty.add(sessionId);
    this.flush();
  }

  dismissActivity(sessionId: string, ref: PrRef): void {
    const record = this.requireFollowed(sessionId, ref);
    if (!record.activity) return;
    this.deps.store.saveFollowed(afterOpenedOnGitHub(record, this.now(), this.watching()));
    this.dirty.add(sessionId);
    this.flush();
  }

  /**
   * The popover opened or closed. Opening reads this PR now (the user is looking), keeps it on the 30 second cadence while the popover
   * is open, and answers with the threads and CI jobs only the popover shows.
   */
  async detail(sessionId: string, ref: PrRef, open: boolean): Promise<DetailReply | undefined> {
    const record = this.requireFollowed(sessionId, ref);
    const key = prKey(record);
    if (!open) {
      this.popovers.delete(key);
      return undefined;
    }
    if (this.unreadable.has(key)) return undefined;
    this.popovers.set(key, this.now() + POPOVER_HINT_MS);
    const split = splitRepo(record.repo);
    if (!split) throw new GithubConnectorError("githubInvalid", "The repository name is not valid.");
    // The queue sends one request at a time, so the popover's own list goes first: the threads and CI jobs arrive after one round
    // trip, and the summary read queued right behind it refreshes the chip without holding the list back.
    const detailRead = this.deps.queue.graphql(DETAIL_QUERY, { owner: split.owner, name: split.name, number: record.number }, { priority: "user", key: `detail:${key}` });
    const statusRead = this.readBatches([record], "user", cadenceFor(this.deps.queue.throttle().mode))
      .then(() => {
        this.flush();
        // The sleeping loop may still be waiting for the old five-minute deadline.
        this.kick();
      })
      .catch(() => undefined);
    let read: GraphqlRead;
    try {
      read = await detailRead;
    } catch (error) {
      throw new GithubConnectorError("githubUnavailable", message(error));
    }
    const known = this.statuses.get(key)?.status;
    const detail = read.data === undefined ? undefined : parseDetail(read.data, record, known ? { unresolvedTotal: known.threads.unresolved, threadsTotal: known.threads.total } : undefined);
    if (!detail) {
      // No pull request in the answer: the summary read decides whether this account just cannot see it (no threads to list then).
      await statusRead;
      if (this.unreadable.has(key)) return undefined;
      throw new GithubConnectorError("githubNotFound", read.errors?.[0]?.message ?? "GitHub did not return this pull request.");
    }
    return detailReply(sessionId, detail, this.now());
  }

  /** A popover button: runs `gh` in the Pickle's folder and answers with what happened. A refusal or a `gh` failure is an answer, not an error. */
  async runAction(sessionId: string, ref: PrRef, request: PrActionRequest): Promise<ActionReply> {
    const record = this.requireFollowed(sessionId, ref);
    const reply = (ok: boolean, text?: string): ActionReply => ({ sessionId, repo: record.repo, number: record.number, kind: request.kind, ok, ...(text === undefined ? {} : { message: text }) });
    if (this.unreadable.has(prKey(record))) return reply(false, "The active GitHub account cannot see this pull request.");
    const known = this.statuses.get(prKey(record))?.status;
    let action;
    try {
      action = readAction(request);
      checkAction(action, known);
    } catch (error) {
      if (error instanceof PrActionRefusal) return reply(false, error.message);
      throw error;
    }
    const info = await this.deps.readSession(sessionId);
    if (!info?.cwd) return reply(false, "The Pickle's folder is not known.");
    const args = ghArguments(action, record.repo, record.number);
    const cwd = info.cwd;
    const output = await this.deps.queue.write(() => this.deps.runGh(cwd, args));
    if (output.exitCode !== 0 || output.spawnError !== undefined || output.timedOut) {
      // `gh` printed no headers here, so only its words say the limit was hit.
      if (isGhRateLimitOutput(`${output.stderr}\n${output.stdout}`)) this.deps.queue.noteExternalLimit({});
      return reply(false, ghFailureMessage(output));
    }
    // The merge went through. Only then does the remote head branch go, and only that: the Pickle's local branch and checkout stay.
    // A branch left standing is not a failed merge: `ok` stays true and `message` is the reason, for the popover to show beside "merged".
    let branchDeleted = false;
    let branchNote: string | undefined;
    if (action.kind === "merge" && action.deleteBranch) {
      const plan = branchDeletionPlan(record.repo, known);
      if (plan.kind === "skip") {
        branchNote = plan.reason;
      } else {
        const deletion = await this.deps.queue.write(() => this.deps.runGh(cwd, plan.args));
        if (deletion.exitCode === 0 || isBranchAlreadyGone(deletion)) branchDeleted = true;
        else branchNote = ghFailureMessage(deletion);
      }
    }
    await this.deps.note(sessionId, systemNote(action, record.number, branchDeleted)).catch((error: unknown) => this.log("github action note failed", { sessionId, error: message(error) }));
    // The PR changed: read it again now so the popover shows the result.
    this.dueAtMs.set(prKey(record), 0);
    await this.readBatches([record], "user", cadenceFor(this.deps.queue.throttle().mode)).catch(() => false);
    this.flush();
    return reply(true, branchNote);
  }

  // MARK: Response styles (docs/github-connector-plan.md, "대응 방식")

  private language(): StyleLanguage {
    return this.deps.store.readStyleSettings().language ?? "en";
  }

  /** The styles as the clients see them, with the unedited built-ins in the language the app last told. */
  private styleList(): ResponseStyle[] {
    const settings = this.deps.store.readStyleSettings();
    return resolveStyles(this.deps.store.listStyles(), settings.defaultStyleId, settings.language ?? "en");
  }

  private stylesEvent(extra: { commandId?: string; styleId?: string } = {}): StylesReply {
    const styles = this.styleList();
    return { ...(extra.commandId === undefined ? {} : { commandId: extra.commandId }), ...(extra.styleId === undefined ? {} : { styleId: extra.styleId }), revision: this.styleRevision, language: this.language(), defaultStyleId: defaultOf(styles).id, styles };
  }

  /** Keeps the language the app said it shows; true when it changed. */
  private noteLanguage(language: StyleLanguage): boolean {
    if (this.deps.store.readStyleSettings().language === language) return false;
    this.deps.store.writeStyleSettings({ language });
    return true;
  }

  /**
   * The styles (or the language they are drawn in) changed: every client gets them again, the asker's copy tagged with its command,
   * and the summaries are sent again because they name the style of each PR. The asker may not have registered `github` (the CLI
   * does not), so it is answered through the command's own client.
   */
  private stylesChanged(asker?: StyleAsker): void {
    this.styleRevision += 1;
    for (const client of [...this.clients]) {
      if (client !== asker?.client) client.sendResponseStyles(this.stylesEvent());
    }
    if (asker) asker.client.sendResponseStyles(this.stylesEvent({ commandId: asker.commandId, ...(asker.styleId === undefined ? {} : { styleId: asker.styleId }) }));
    this.emitAll();
  }

  /** `githubResponseStyles`: the asker gets the list; the language, when given, is kept first. */
  listStyles(client: FollowClient, commandId: string, language?: StyleLanguage): void {
    if (language !== undefined && this.noteLanguage(language)) this.stylesChanged({ client, commandId });
    else client.sendResponseStyles(this.stylesEvent({ commandId }));
  }

  /** `githubSaveResponseStyle`: creates a custom style, or changes one (a built-in too). */
  saveStyle(client: FollowClient, commandId: string, input: { styleId?: string | undefined; name: string; instruction: string; makeDefault?: boolean | undefined }): void {
    const styles = this.styleList();
    const name = invalidAsRefusal(() => cleanName(input.name));
    const instruction = invalidAsRefusal(() => cleanInstruction(input.instruction));
    const existing = input.styleId === undefined ? undefined : this.requireStyle(styles, input.styleId);
    if (nameTaken(styles, name, existing?.id)) throw new GithubConnectorError("githubStyleNameTaken", `Another response style is already called "${name}".`);
    const id = existing?.id ?? `style-${randomUUID()}`;
    if (existing !== undefined && isBuiltInStyleId(existing.id)) {
      const row = builtInRow(existing.id, name, instruction, this.language());
      if (row) this.deps.store.saveStyle(row);
      else this.deps.store.removeStyle(existing.id);
    } else {
      this.deps.store.saveStyle({ id, name, instruction });
    }
    if (input.makeDefault === true) this.deps.store.writeStyleSettings({ defaultStyleId: id });
    this.stylesChanged({ client, commandId, styleId: id });
  }

  /** `githubDeleteResponseStyle`: a custom style goes; a PR that chose it, or the default, falls back to the default (to "ask" when it was the default itself). */
  deleteStyle(client: FollowClient, commandId: string, styleId: string): void {
    const style = this.requireStyle(this.styleList(), styleId);
    if (style.builtIn !== undefined) throw new GithubConnectorError("githubInvalid", "A built-in response style cannot be deleted.");
    this.deps.store.removeStyle(styleId);
    if (this.deps.store.readStyleSettings().defaultStyleId === styleId) this.deps.store.writeStyleSettings({ defaultStyleId: "ask" });
    this.stylesChanged({ client, commandId });
  }

  /** `githubResetResponseStyle`: "기본값으로 되돌리기". */
  resetStyle(client: FollowClient, commandId: string, styleId: string): void {
    this.requireStyle(this.styleList(), styleId);
    this.deps.store.removeStyle(styleId);
    this.stylesChanged({ client, commandId, styleId });
  }

  setDefaultStyle(client: FollowClient, commandId: string, styleId: string): void {
    this.requireStyle(this.styleList(), styleId);
    this.deps.store.writeStyleSettings({ defaultStyleId: styleId });
    this.stylesChanged({ client, commandId, styleId });
  }

  /** `githubResponsePreview`: the message a hand-off would send, built by the same code that sends it. */
  preview(input: { styleId?: string | undefined; instruction?: string | undefined; sessionId?: string | undefined; repo?: string | undefined; number?: number | undefined }): PreviewReply {
    const named = [input.sessionId, input.repo, input.number].filter((part) => part !== undefined).length;
    if (named !== 0 && named !== 3) throw new GithubConnectorError("githubInvalid", "Name the pull request with sessionId, repo, and number together, or not at all.");
    const record = named === 3 ? this.requireFollowed(input.sessionId as string, { repo: input.repo as string, number: input.number as number }) : undefined;
    const counts = record ? allCounts(record) : undefined;
    const real = record !== undefined && counts !== undefined && totalOf(counts) > 0;
    const header: HandOffInput = real ? this.handOffInput(record, counts, "user") : record ? { ...EXAMPLE_HAND_OFF, repo: record.repo, number: record.number, url: this.handOffInput(record, EXAMPLE_HAND_OFF.counts, "user").url } : EXAMPLE_HAND_OFF;
    const chosen = this.instructionFor(record, this.styleList(), { styleId: input.styleId, instruction: input.instruction?.trim() });
    const context = buildHandOffContext(header, this.language());
    const parts = { context, instruction: chosen.instruction, ...(chosen.note === undefined ? {} : { note: chosen.note }) };
    return { text: joinHandOff(parts), ...parts, example: !real };
  }

  // MARK: Pickle tools

  /** `pr_follow`: follows the PR for the Pickle's session, unless another Pickle does and `move` was not said. */
  async followFromAgent(sessionId: string, request: { repo?: string; number: number; move?: boolean }): Promise<FollowedPullRequest> {
    let repo = request.repo;
    if (repo === undefined) {
      const info = await this.deps.readSession(sessionId);
      repo = info?.cwd ? await this.deps.resolveRepo(info.cwd) : undefined;
      if (repo === undefined) throw new GithubConnectorError("githubInvalid", "Give the repository as owner/name: the Pickle's folder does not name a GitHub repository.");
    }
    return this.follow(sessionId, { repo, number: request.number }, request.move === true);
  }

  /** `pr_unfollow`: the same as the user's "PR과의 연결 끊기". */
  unfollowFromAgent(sessionId: string, request: { repo?: string; number: number }): { repo: string; number: number } {
    const record = this.deps.store.listFollowed().find((entry) => entry.sessionId === sessionId && entry.number === request.number && (request.repo === undefined || entry.repo.toLowerCase() === request.repo.toLowerCase()));
    if (!record) throw new GithubConnectorError("githubNotFound", `This Pickle does not watch pull request #${request.number}.`);
    this.unlink(sessionId, record);
    return { repo: record.repo, number: record.number };
  }

  private async follow(sessionId: string, ref: PrRef, move: boolean): Promise<FollowedPullRequest> {
    await this.ensureConnected();
    if (!splitRepo(ref.repo)) throw new GithubConnectorError("githubInvalid", "The repository must be owner/name.");
    const before = this.ownerCheck(sessionId, ref, move);
    if (before.kind === "already") return before.result;
    const nowMs = this.now();
    const probe = newFollowedRecord({ repo: ref.repo, number: ref.number, sessionId, origin: "manual", nowMs });
    // Read it first: a number that names nothing, or a PR this account cannot see, is told now.
    const cadence = cadenceFor(this.deps.queue.throttle().mode);
    const { query, aliases } = buildStatusQuery([probe]);
    let read: GraphqlRead;
    try {
      read = await this.deps.queue.graphql(query, {}, { priority: "user", key: `status:${prKey(probe)}` });
    } catch (error) {
      throw new GithubConnectorError("githubUnavailable", message(error));
    }
    const { statuses } = parseStatusBatch(read.data ?? undefined, aliases);
    const status = statuses.get(prKey(probe));
    if (!status) throw new GithubConnectorError("githubNotFound", `${ref.repo}#${ref.number} was not found, or this GitHub account cannot see it.`);
    // Another Pickle may have linked it while GitHub answered: the owner is looked at again, so only `move` takes it.
    const after = this.ownerCheck(sessionId, ref, move);
    if (after.kind === "already") return after.result;
    const existing = after.existing;
    if (existing) {
      this.deps.store.removeFollowed(existing);
      this.forgetPullRequest(existing);
      this.dirty.add(existing.sessionId);
    }
    const record = { ...probe, repo: status.repo, state: status.state, ...(status.state === "open" ? {} : { followUntilMs: nowMs + 14 * 24 * 3_600_000 }) };
    this.deps.store.saveFollowed(record);
    this.forgetUnlinked(sessionId, ref, status.repo);
    await this.applyStatus(record, status, cadence);
    this.dirty.add(sessionId);
    this.flush();
    this.kick();
    return { repo: status.repo, number: status.number, url: status.url, title: status.title, state: status.state, alreadyFollowing: false, ...(existing ? { movedFrom: existing.sessionId } : {}) };
  }

  /**
   * Refuses a follow while `gh` is not usable. A stored "not connected" may be old (the look that set it failed once, or `gh` was
   * fixed outside Picky), so it looks at `gh` once more before it says so. A running login or download is told as busy.
   */
  private async ensureConnected(): Promise<void> {
    if (this.active()) return;
    const state = this.deps.connector.snapshot().state;
    if (state === "signingIn" || state === "installing") {
      throw new GithubConnectorError("githubBusy", "GitHub sign-in or the gh download is still running in Hub > Integrations. Try again when it finishes.");
    }
    await this.deps.connector.refresh?.().catch((error: unknown) => this.log("github look before follow failed", { error: message(error) }));
    if (!this.active()) throw new GithubConnectorError("githubNotSignedIn", "GitHub is not connected. Ask the user to connect it in Hub > Integrations.");
  }

  /** Who follows the PR now: this session (nothing to do), another one (refused without `move`), or nobody. */
  private ownerCheck(sessionId: string, ref: PrRef, move: boolean): { kind: "already"; result: FollowedPullRequest } | { kind: "free"; existing: FollowedPrRecord | undefined } {
    const existing = this.deps.store.getFollowed(ref);
    if (existing?.sessionId === sessionId) {
      if (this.forgetUnlinked(sessionId, ref, existing.repo)) this.flush();
      const cached = this.statuses.get(prKey(existing))?.status;
      return { kind: "already", result: { repo: existing.repo, number: existing.number, url: cached?.url ?? `https://github.com/${existing.repo}/pull/${existing.number}`, title: cached?.title ?? "", state: existing.state, alreadyFollowing: true } };
    }
    if (existing && !move) {
      throw new GithubConnectorError("githubFollowedElsewhere", `Another Pickle (${existing.sessionId}) watches ${ref.repo}#${ref.number}. Ask the user whether to move it here, then call pr_follow again with move: true.`);
    }
    return { kind: "free", existing };
  }

  /** The session follows the PR now, so its "unlinked" row goes (under the name asked for and the one GitHub gave). True when one went. */
  private forgetUnlinked(sessionId: string, ref: PrRef, repo: string): boolean {
    const refs = repo === ref.repo ? [ref] : [ref, { repo, number: ref.number }];
    if (!refs.some((entry) => this.deps.store.isUnlinked(sessionId, entry))) return false;
    for (const entry of refs) this.deps.store.removeUnlinked(sessionId, entry);
    this.dirty.add(sessionId);
    return true;
  }

  // MARK: Sending

  private entry(sessionId: string): GithubSessionPullRequests {
    const watching = this.watching();
    const styles = this.styleList();
    const pullRequests = this.deps.store
      .listFollowed()
      .filter((record) => record.sessionId === sessionId)
      .flatMap((record) => {
        const cached = this.statuses.get(prKey(record));
        const unreadable = this.unreadable.has(prKey(record));
        const style = styleOrDefault(styles, record.responseStyleId);
        if (cached) return [buildSummary(record, style, cached.status, cached.checkedAtMs, watching, unreadable)];
        // Nothing read in this run (the Host restarted) and the account cannot see it: the row stays, from what the record kept.
        return unreadable ? [buildUnreadableSummary(record, style, this.now())] : [];
      });
    const unlinked = this.deps.store.listUnlinked(sessionId).map((entry) => ({
      repo: entry.repo,
      number: entry.number,
      url: `https://github.com/${entry.repo}/pull/${entry.number}`,
      ...(entry.title === undefined ? {} : { title: entry.title }),
    }));
    return { sessionId, pullRequests, unlinked };
  }

  private allEntries(): GithubSessionPullRequests[] {
    const ids = new Set<string>();
    for (const record of this.deps.store.listFollowed()) ids.add(record.sessionId);
    for (const entry of this.deps.store.listUnlinked()) ids.add(entry.sessionId);
    return [...ids].map((sessionId) => this.entry(sessionId)).filter((entry) => entry.pullRequests.length > 0 || entry.unlinked.length > 0);
  }

  private emitAll(): void {
    for (const id of this.lastSent.keys()) this.dirty.add(id);
    for (const entry of this.allEntries()) this.dirty.add(entry.sessionId);
    for (const id of this.lastSent.keys()) this.lastSent.delete(id);
    this.flush();
  }

  /** Sends the sessions whose summaries changed since the last send. An unchanged one is resent once a minute so "last checked" moves. */
  private flush(): void {
    if (this.dirty.size === 0) return;
    const nowMs = this.now();
    const sessions: GithubSessionPullRequests[] = [];
    for (const sessionId of this.dirty) {
      const entry = this.entry(sessionId);
      const json = JSON.stringify(entry, (key, value: unknown) => (key === "checkedAt" ? undefined : value));
      const checkedAtMs = Math.max(0, ...entry.pullRequests.map((summary) => Date.parse(summary.checkedAt)));
      const sent = this.lastSent.get(sessionId);
      const empty = entry.pullRequests.length === 0 && entry.unlinked.length === 0;
      if (sent && sent.json === json && checkedAtMs - sent.checkedAtMs < RESEND_UNCHANGED_MS) continue;
      if (!sent && empty) continue;
      // A session with nothing to show needs no memory of what was sent: the empty entry below is the last the clients get.
      if (empty) this.lastSent.delete(sessionId);
      else this.lastSent.set(sessionId, { json, checkedAtMs: checkedAtMs === 0 ? nowMs : checkedAtMs });
      sessions.push(entry);
    }
    this.dirty.clear();
    if (sessions.length === 0 || this.clients.size === 0) return;
    this.revision += 1;
    const event = { revision: this.revision, full: false, watching: this.watching(), sessions };
    for (const client of [...this.clients]) client.sendPullRequests(event);
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.deps.log?.(event, fields);
  }
}

function detailReply(sessionId: string, detail: PullRequestDetail, nowMs: number): DetailReply {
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

/** What an automatic hand-off is recorded as: "asking" and "acting" only for a built-in style as it was written, and a neutral mark for anything else. */
function handedStyleOf(style: ResponseStyle | undefined): HandedStyle {
  if (style?.builtIn !== undefined && style.edited !== true) return { handling: style.builtIn === "ask" ? "asking" : "acting", styleName: style.name };
  return { handling: "handed", styleName: style?.name ?? "" };
}

/** A style, name, or note the user wrote that does not fit is the client's mistake: it is refused as an invalid command. */
function invalidAsRefusal<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof StyleInvalid) throw new GithubConnectorError("githubInvalid", error.message);
    throw error;
  }
}

function titleOf(cached: CachedStatus | undefined): { title?: string } {
  return cached?.status.title ? { title: cached.status.title } : {};
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
