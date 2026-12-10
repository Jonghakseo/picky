import type { LogField } from "../local-log.js";

/**
 * A finished Pickle's completion, as the daemon that ran it snapshotted it (docs/multi-platform-plan.md 6.7, step 2g). The channels
 * are the ones on when the work ended, so a later change of the bell does not change what was already decided.
 */
export interface PickleCompletion {
  sessionId: string;
  prompt: string;
  cwd?: string;
  /** `<sessionId>:<revision>`: stable for one completion, so the same completion reported twice is recognized. */
  completionId: string;
  title: string;
  status: "completed";
  summary?: string;
  notifyMainOnCompletion: boolean;
  notifyMacOSOnCompletion: boolean;
}

/** What a desktop client needs to show the macOS banner. It decides whether to show it (an open card needs none). */
export interface PickleCompletionNotice {
  completionId: string;
  sessionId: string;
  title: string;
  status: "completed";
  summary?: string;
}

export interface CompletionChannels {
  main: boolean;
  macOS: boolean;
}

/** Only a completed Pickle is announced; each channel follows its own flag. Equal to what the app's routing policy decided before the Host took it over. */
export function completionChannels(completion: Pick<PickleCompletion, "status" | "notifyMainOnCompletion" | "notifyMacOSOnCompletion">): CompletionChannels {
  if (completion.status !== "completed") return { main: false, macOS: false };
  return { main: completion.notifyMainOnCompletion, macOS: completion.notifyMacOSOnCompletion };
}

export interface CompletionRouterOptions {
  /** Delivers the completion to the primary's main agent. Resolves once the primary accepted it; rejects when it refused or did not answer. */
  deliverMain(completion: PickleCompletion): Promise<void>;
  /** Sends the notice to every desktop client and returns how many it was sent to. */
  notifyDesktops(notice: PickleCompletionNotice): number;
  /**
   * Keeps a banner that reached no desktop client somewhere lasting, and resolves whether it did. Only a background Host passes it
   * (docs/host-background-mode.md): it posts an inbox item, which the app announces when it connects again. A banner kept this way
   * is delivered, so it is neither held nor sent to a desktop client later. When it is absent, or resolves false or rejects, the
   * banner is held as before.
   */
  keepWithoutDesktop?: (notice: PickleCompletionNotice) => Promise<boolean>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /** The clock for the time bound on a held notice; tests inject their own. */
  now?: () => number;
}

/** A banner nobody could be sent is kept this long for a desktop client that registers (a reconnecting or relaunching app). */
export const HELD_NOTICE_TTL_MS = 120_000;
/** At most this many undelivered banners are kept; the oldest is dropped first. */
export const MAX_HELD_NOTICES = 50;

/** How many delivered channels the router remembers. A completion is reported again only soon after it was, so the oldest can go. */
const MAX_REMEMBERED = 4_096;

/**
 * Decides where a Pickle's completion goes and delivers it once per completion id and channel. The state is Host memory: it
 * covers the same completion reported twice by a daemon, and a Host restart forgets it. The primary's own guard
 * (`acceptedExternalIds`) is what stops a second main-agent turn after a restart; the app's own set stops a second banner.
 *
 * A channel is remembered only once it was delivered: for the main agent that is the primary accepting it, for macOS that is at
 * least one desktop client having been sent the notice. A main delivery that failed is therefore not remembered, and the same
 * completion reported again tries again. The Host does not retry by itself.
 *
 * A banner that reached no desktop client (the app is reconnecting or relaunching) is held, because the daemon that reported it
 * counts it as delivered and does not report it again. The next desktop client that registers is sent the held banners
 * (`deliverHeldNotices`). The hold is bounded in time and count; a banner dropped at a bound is logged. A background Host, which
 * outlives the app, keeps such a banner as an inbox item instead (`keepWithoutDesktop`), and holds it only when that fails.
 */
export class CompletionRouter {
  private readonly delivered = new Set<string>();
  private readonly held = new Map<string, { notice: PickleCompletionNotice; heldAt: number }>();
  private readonly mainInFlight = new Map<string, Promise<void>>();
  /** Banners being kept through `keepWithoutDesktop`, so the same completion reported meanwhile waits for that one. */
  private readonly keeping = new Map<string, Promise<void>>();

  constructor(private readonly options: CompletionRouterOptions) {}

  /** Resolves when every channel the completion asked for is delivered (or needed no delivery); rejects with the main agent's refusal. */
  async route(completion: PickleCompletion): Promise<void> {
    const channels = completionChannels(completion);
    const macOS = channels.macOS ? this.notifyDesktops(completion) : Promise.resolve();
    try {
      if (channels.main) await this.deliverMainOnce(completion);
    } finally {
      await macOS;
    }
  }

  /**
   * A desktop client registered: sends it the banners that had no client to go to, oldest first, and returns how many it was
   * sent. `send` returns whether the client took the notice (a core client takes none, and nothing is sent to it). A notice
   * sent here is delivered, so a desktop client that registers later is not sent it again.
   */
  deliverHeldNotices(send: (notice: PickleCompletionNotice) => boolean): number {
    this.dropExpiredNotices();
    let sent = 0;
    for (const [completionId, held] of [...this.held]) {
      if (!send(held.notice)) break;
      this.held.delete(completionId);
      this.remember(`${completionId}:macos`);
      sent += 1;
      this.options.log?.("held completion notice delivered", { sessionId: held.notice.sessionId, completionId });
    }
    return sent;
  }

  private async notifyDesktops(completion: PickleCompletion): Promise<void> {
    const key = `${completion.completionId}:macos`;
    if (this.delivered.has(key)) return;
    const keeping = this.keeping.get(key);
    if (keeping) return await keeping;
    const notice: PickleCompletionNotice = {
      completionId: completion.completionId,
      sessionId: completion.sessionId,
      title: completion.title,
      status: completion.status,
      ...(completion.summary !== undefined ? { summary: completion.summary } : {}),
    };
    if (this.options.notifyDesktops(notice) > 0) {
      this.held.delete(completion.completionId);
      this.remember(key);
      return;
    }
    const keep = this.options.keepWithoutDesktop;
    if (keep) {
      const attempt = this.keepOnce(key, notice, keep);
      this.keeping.set(key, attempt);
      try {
        await attempt;
      } finally {
        this.keeping.delete(key);
      }
      return;
    }
    this.options.log?.("completion notice has no desktop client", { sessionId: completion.sessionId, completionId: completion.completionId, held: true });
    this.hold(notice);
  }

  private async keepOnce(key: string, notice: PickleCompletionNotice, keep: (notice: PickleCompletionNotice) => Promise<boolean>): Promise<void> {
    let kept = false;
    try {
      kept = await keep(notice);
    } catch (error) {
      this.options.log?.("completion notice not kept in the inbox", { sessionId: notice.sessionId, completionId: notice.completionId, error: error instanceof Error ? error.message : String(error) });
    }
    if (kept) {
      this.remember(key);
      this.options.log?.("completion notice has no desktop client", { sessionId: notice.sessionId, completionId: notice.completionId, keptInInbox: true });
      return;
    }
    this.options.log?.("completion notice has no desktop client", { sessionId: notice.sessionId, completionId: notice.completionId, held: true });
    this.hold(notice);
  }

  private hold(notice: PickleCompletionNotice): void {
    this.dropExpiredNotices();
    if (!this.held.has(notice.completionId)) this.held.set(notice.completionId, { notice, heldAt: this.now() });
    while (this.held.size > MAX_HELD_NOTICES) {
      const oldest = this.held.entries().next().value;
      if (oldest === undefined) break;
      this.held.delete(oldest[0]);
      this.options.log?.("held completion notice dropped", { sessionId: oldest[1].notice.sessionId, completionId: oldest[0], reason: "too many held" });
    }
  }

  private dropExpiredNotices(): void {
    const cutoff = this.now() - HELD_NOTICE_TTL_MS;
    for (const [completionId, held] of [...this.held]) {
      if (held.heldAt > cutoff) continue;
      this.held.delete(completionId);
      this.options.log?.("held completion notice dropped", { sessionId: held.notice.sessionId, completionId, reason: "no desktop client within the time bound" });
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private async deliverMainOnce(completion: PickleCompletion): Promise<void> {
    const key = `${completion.completionId}:main`;
    if (this.delivered.has(key)) return;
    const running = this.mainInFlight.get(key);
    if (running) return await running;
    const attempt = this.options.deliverMain(completion).then(() => { this.remember(key); });
    this.mainInFlight.set(key, attempt);
    try {
      await attempt;
    } catch (error) {
      this.options.log?.("completion not delivered to the main agent", { sessionId: completion.sessionId, completionId: completion.completionId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      if (this.mainInFlight.get(key) === attempt) this.mainInFlight.delete(key);
    }
  }

  private remember(key: string): void {
    this.delivered.add(key);
    if (this.delivered.size > MAX_REMEMBERED) {
      const oldest = this.delivered.values().next().value;
      if (oldest !== undefined) this.delivered.delete(oldest);
    }
  }
}
