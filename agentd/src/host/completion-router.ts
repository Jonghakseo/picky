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
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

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
 */
export class CompletionRouter {
  private readonly delivered = new Set<string>();
  private readonly mainInFlight = new Map<string, Promise<void>>();

  constructor(private readonly options: CompletionRouterOptions) {}

  /** Resolves when every channel the completion asked for is delivered (or needed no delivery); rejects with the main agent's refusal. */
  async route(completion: PickleCompletion): Promise<void> {
    const channels = completionChannels(completion);
    if (channels.macOS) this.notifyDesktops(completion);
    if (channels.main) await this.deliverMainOnce(completion);
  }

  private notifyDesktops(completion: PickleCompletion): void {
    const key = `${completion.completionId}:macos`;
    if (this.delivered.has(key)) return;
    const sent = this.options.notifyDesktops({
      completionId: completion.completionId,
      sessionId: completion.sessionId,
      title: completion.title,
      status: completion.status,
      ...(completion.summary !== undefined ? { summary: completion.summary } : {}),
    });
    if (sent > 0) this.remember(key);
    else this.options.log?.("completion notice has no desktop client", { sessionId: completion.sessionId, completionId: completion.completionId });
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
