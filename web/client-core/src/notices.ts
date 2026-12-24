import type { Log } from "./log";
import type { CompletionNotice } from "./page/protocol";

/** Who shows what only a desktop client gets: finished Pickles' notices, narration, and overlays. */
export interface Presenter {
  /**
   * Nobody acknowledged the notice in time, or client-core stops before somebody did. The Host will not send it again, so the
   * embedder has to put it where the user finds it.
   */
  onUnacknowledged(notice: CompletionNotice): void;
}

/** What a shell does with notices besides the `ui` topic. */
export interface NoticeSurface {
  show(notice: CompletionNotice): void;
  withdraw(completionId: string): void;
  /** The user can see this Pickle's card now, so it needs no notice (P21-197). */
  isCardVisible(sessionId: string): boolean;
}

const MAX_NOTICES = 20;
const MAX_REMEMBERED_COMPLETIONS = 200;

/** The notices the presenter was given, each until it is dismissed. */
export class NoticeDesk {
  private notices: CompletionNotice[] = [];
  private readonly seen = new Set<string>();
  private readonly waiting = new Map<string, { notice: CompletionNotice; timer: NodeJS.Timeout }>();

  constructor(private readonly presenter: () => Presenter | undefined, private readonly surface: NoticeSurface | undefined, private readonly acknowledgeMs: number, private readonly log: Log) {}

  list(): CompletionNotice[] {
    return this.notices;
  }

  /** Once per completion, also when the Host announces it again after a reconnect. */
  add(notice: CompletionNotice): void {
    if (this.seen.has(notice.completionId)) return;
    this.seen.add(notice.completionId);
    if (this.seen.size > MAX_REMEMBERED_COMPLETIONS) this.seen.delete(this.seen.values().next().value!);
    // Not kept for later either: the user saw the end of the work.
    if (this.surface?.isCardVisible(notice.sessionId)) return;
    this.notices = [...this.notices, notice].slice(-MAX_NOTICES);
    this.waiting.set(notice.completionId, { notice, timer: setTimeout(() => this.report(notice.completionId), this.acknowledgeMs) });
    this.surface?.show(notice);
  }

  get(completionId: string): CompletionNotice | undefined {
    return this.notices.find((notice) => notice.completionId === completionId);
  }

  acknowledge(completionId: string): void {
    clearTimeout(this.waiting.get(completionId)?.timer);
    this.waiting.delete(completionId);
  }

  dismiss(completionId: string): void {
    this.acknowledge(completionId);
    if (this.get(completionId)) this.surface?.withdraw(completionId);
    this.notices = this.notices.filter((notice) => notice.completionId !== completionId);
  }

  /** The presenter leaves: what it did not take goes back to the embedder. */
  stop(): void {
    for (const completionId of [...this.waiting.keys()]) this.report(completionId);
  }

  private report(completionId: string): void {
    const notice = this.waiting.get(completionId)?.notice;
    if (!notice) return;
    this.acknowledge(completionId);
    this.log("completion notice not acknowledged", { sessionId: notice.sessionId, completionId });
    this.presenter()?.onUnacknowledged(notice);
  }
}
