/**
 * What the Host pushes for the dock and its notices besides the Pickles: alarms, mailbox arrivals, waiting Vault uses, and the pull
 * requests each Pickle follows.
 */
import type { Alarm } from "@src/features/alarms/schema";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { AlarmsState, GithubPullRequestDetail, GithubResponseStyle, GithubSession, GithubState, InboxItemSummary, InboxState, VaultNotice, VaultState } from "../page/protocol";
import { knownJobs, knownPullRequest } from "./github-values";

/** The Host takes no more. */import { MailArrivals } from "./mail-arrivals";

const MAX_TRACKED = 500;
/** The dock changes in bursts (P22-164). */
const TRACK_DELAY_MS = 300;

export type BoardTopic = "alarms" | "inbox" | "vault" | "github";

export interface NoticeBoardsHandlers {
  send(command: HostCommand): void;
  onChanged(topic: BoardTopic): void;
  onAlarms(alarms: readonly Alarm[]): void;
  /** New mail, and who tells the user: the dock's row, a notice in its place, or nobody. */
  onArrived(item: InboxItemSummary): "dock" | "notice" | "nobody";
  /** A Vault use waits and no page showed it. */
  onVaultUnseen(): void;
  /** For the texts the Host writes itself (built-in GitHub response styles). */
  language(): "ko" | "en";
}

interface FollowedSession extends Omit<GithubSession, "unread"> {
  /** The activity the user has seen, by pull request. In memory only, as on the Mac. */
  seen: Record<string, string>;
}

export class NoticeBoards {
  private alarms: Alarm[] = [];
  /** Alarms with a button's command on its way. */
  private readonly acting = new Set<string>();
  private inbox: Omit<InboxState, "arrivals" | "otherArrivals"> = { loaded: false, newCount: 0 };
  readonly arrivals = new MailArrivals(() => this.handlers.onChanged("inbox"));
  private vaultNotices: VaultNotice[] = [];
  private readonly vaultTimers = new Map<string, NodeJS.Timeout>();
  private readonly takenVaultNotices = new Set<string>();
  private watching = true;
  private styles: GithubResponseStyle[] = [];
  private readonly followed = new Map<string, FollowedSession>();
  private live = false;
  private shown: string[] = [];
  private trackTimer?: NodeJS.Timeout;

  constructor(private readonly handlers: NoticeBoardsHandlers, private readonly acknowledgeMs: number) {}

  state(topic: BoardTopic): AlarmsState | InboxState | VaultState | GithubState {
    switch (topic) {
      case "alarms": return { alarms: this.alarms };
      case "inbox": return { ...this.inbox, arrivals: this.arrivals.list, otherArrivals: this.arrivals.others };
      case "vault": return { notices: this.vaultNotices };
      case "github": return this.github();
    }
  }

  /** Takes a frame of these boards; returns false for any other. */
  receive(frame: HostFrame): boolean {
    switch (frame.type) {
      case "alarmsUpdated":
      case "alarmCommandResult":
        this.alarms = frame.alarms as Alarm[];
        this.handlers.onChanged("alarms");
        this.handlers.onAlarms(this.alarms);
        return true;
      case "inboxSnapshot":
        this.inbox = { loaded: true, newCount: (frame.items as InboxItemSummary[]).filter(({ state }) => state === "new").length };
        this.handlers.onChanged("inbox");
        return true;
      case "inboxItemArrived": {
        const item = frame.item as InboxItemSummary;
        const place = this.handlers.onArrived(item);
        if (place === "dock") this.arrivals.add(item);
        else if (place === "notice") this.arrivals.clear();
        return true;
      }
      case "vaultSnapshot":
        this.replaceVaultNotices(frame.notices as VaultNotice[]);
        return true;
      case "githubPullRequestsUpdated":
        this.updatePullRequests(frame);
        return true;
      case "githubResponseStylesUpdated":
        this.styles = frame.styles as GithubResponseStyle[];
        this.handlers.onChanged("github");
        return true;
      case "githubPullRequestDetail":
        this.updateDetail(frame);
        return true;
      default:
        return false;
    }
  }

  connected(): void {
    this.live = true;
    this.track();
  }

  /** The next connection starts with whole lists. An alarm and a pull request stay on screen, a waiting use cannot be answered. */
  disconnected(): void {
    this.live = false;
    this.replaceVaultNotices([]);
    this.inbox = { loaded: false, newCount: 0 };
    this.handlers.onChanged("inbox");
  }

  stop(): void {
    clearTimeout(this.trackTimer);
    this.arrivals.stop();
    for (const timer of this.vaultTimers.values()) clearTimeout(timer);
  }

  /** One command at a time for an alarm: a second click is ignored. */
  async actOnAlarm(alarmId: string, act: () => Promise<null>): Promise<null> {
    if (this.acting.has(alarmId)) return null;
    this.acting.add(alarmId);
    try {
      return await act();
    } finally {
      this.acting.delete(alarmId);
    }
  }

  /** The user can see that a stored credential is about to be used. */
  acknowledgeVaultNotice(noticeId: string): void {
    this.takenVaultNotices.add(noticeId);
    clearTimeout(this.vaultTimers.get(noticeId));
    this.vaultTimers.delete(noticeId);
  }

  /** The user opened the pull requests of this Pickle: their news is no news any more (P22-166). */
  markActivitySeen(sessionId: string): void {
    const session = this.followed.get(sessionId);
    if (!session) return;
    const seen = Object.fromEntries(session.pullRequests.flatMap((pull) => (pull.activity ? [[pullRequestId(pull), pull.activity.at]] : [])));
    this.followed.set(sessionId, { ...session, seen });
    this.handlers.onChanged("github");
  }

  forget(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.followed.delete(sessionId);
  }

  /** The Pickles in the dock: the Host follows the pull requests of exactly these. */
  setShown(sessionIds: readonly string[]): void {
    const next = [...sessionIds].sort();
    if (next.join("\n") === this.shown.join("\n")) return;
    this.shown = next;
    if (this.live) this.trackTimer ??= setTimeout(() => this.track(), TRACK_DELAY_MS);
  }

  /** With a `sessionId`: a shown card that wants its pull request read now. */
  trackCommand(sessionId?: string): HostCommand {
    return { type: "githubTrackSessions", sessionIds: this.shown.slice(0, MAX_TRACKED), ...(sessionId ? { sessionId } : {}), language: this.handlers.language() };
  }

  languageChanged(): void {
    this.track();
  }

  private track(): void {
    clearTimeout(this.trackTimer);
    this.trackTimer = undefined;
    if (this.live) this.handlers.send(this.trackCommand());
  }

  private github(): GithubState {
    return {
      watching: this.watching,
      styles: this.styles,
      sessions: Object.fromEntries([...this.followed].map(([sessionId, { seen, ...session }]) => [sessionId, { ...session, unread: this.watching && session.pullRequests.some((pull) => !pull.unreadable && pull.activity !== null && seen[pullRequestId(pull)] !== pull.activity.at) }])),
    };
  }

  private updatePullRequests(frame: HostFrame): void {
    const sessions = frame.sessions as Array<{ sessionId: string } & Pick<GithubSession, "pullRequests" | "unlinked">>;
    this.watching = frame.watching === true;
    const named = new Set(sessions.map(({ sessionId }) => sessionId));
    if (frame.full === true) for (const sessionId of [...this.followed.keys()]) if (!named.has(sessionId)) this.followed.delete(sessionId);
    for (const { sessionId, pullRequests, unlinked } of sessions) {
      const held = this.followed.get(sessionId);
      const detail = held?.detail && pullRequests.some((pull) => pullRequestId(pull) === pullRequestId(held.detail!)) ? held.detail : undefined;
      if (pullRequests.length === 0 && unlinked.length === 0) this.followed.delete(sessionId);
      else this.followed.set(sessionId, { pullRequests: pullRequests.map(knownPullRequest), unlinked, seen: held?.seen ?? {}, ...(detail ? { detail } : {}) });
    }
    this.handlers.onChanged("github");
  }

  private updateDetail(frame: HostFrame): void {
    const { sessionId, repo, number, threads, unresolvedTotal, threadsTotal, moreThreads, ciJobs, passedCount, checkedAt } = frame as HostFrame & GithubPullRequestDetail & { sessionId: string };
    const session = this.followed.get(sessionId);
    if (!session) return;
    this.followed.set(sessionId, { ...session, detail: { repo, number, threads, unresolvedTotal, threadsTotal, moreThreads, ciJobs: knownJobs(ciJobs), passedCount, checkedAt } });
    this.handlers.onChanged("github");
  }

  /**
   * The Host uses the credential at `firesAt` unless somebody objects, and it only waits because a desktop client can show that. A
   * use the user never saw coming must not happen: when no page took the notice, this client stops claiming that it shows them, and
   * the Host then refuses the use as it does without a desktop (`vaultNeedsUser`). A page that looks at the topic again ends that.
   */
  private replaceVaultNotices(notices: VaultNotice[]): void {
    const waiting = new Set(notices.map(({ id }) => id));
    for (const [id, timer] of this.vaultTimers) {
      if (waiting.has(id)) continue;
      clearTimeout(timer);
      this.vaultTimers.delete(id);
    }
    for (const id of this.takenVaultNotices) if (!waiting.has(id)) this.takenVaultNotices.delete(id);
    for (const { id, firesAt } of notices) {
      if (this.vaultTimers.has(id) || this.takenVaultNotices.has(id)) continue;
      const time = Math.min(this.acknowledgeMs, Math.max((Date.parse(firesAt) - Date.now()) / 2, 0));
      this.vaultTimers.set(id, setTimeout(() => {
        this.vaultTimers.delete(id);
        this.handlers.onVaultUnseen();
      }, time));
    }
    this.vaultNotices = [...notices].sort((one, other) => Date.parse(one.firesAt) - Date.parse(other.firesAt));
    this.handlers.onChanged("vault");
  }
}

function pullRequestId({ repo, number }: { repo: string; number: number }): string {
  return `${repo}#${number}`;
}
