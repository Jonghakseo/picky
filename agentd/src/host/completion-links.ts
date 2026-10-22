import type { LogField } from "../local-log.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickleCompletion } from "./completion-router.js";
import { childDaemonId, PRIMARY_DAEMON, type DaemonId, type SessionTopology } from "./session-directory.js";
import { UpstreamLink, type BackoffOptions, type UpstreamConnector } from "./upstream-link.js";

/** The primary reads the completion, may start the main agent for it, and then answers. A local round trip with a model start inside it. */
export const DEFAULT_MAIN_DELIVERY_TIMEOUT_MS = 15_000;

export interface CompletionLinksOptions {
  connector: UpstreamConnector;
  topology: Pick<SessionTopology, "primaryPort" | "liveChildren" | "childFor">;
  /** Decides where a completion goes and delivers it. Rejects with the reason it was not delivered. */
  route(completion: PickleCompletion): Promise<void>;
  mainDeliveryTimeoutMs?: number;
  backoff?: BackoffOptions;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

interface PendingCommand {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface LinkEntry {
  link: UpstreamLink;
  pending: Map<string, PendingCommand>;
  readyWaiters: Array<() => void>;
  commandCount: number;
}

/**
 * The Host's own connection to every live daemon, the primary and each child (docs/multi-platform-plan.md 6.7, step 2g). Each
 * registers as a core client holding `pickleCompletion` and nothing else (no projection), so a daemon always has a place to send a
 * finished Pickle's completion, whether or not any app or phone is connected. The daemon asks (`pickleCompletionRequested`), the
 * Host routes the completion (`CompletionRouter`), and the link answers with `completePickleCompletion`. These links are
 * independent of the clients' relays: a link opens when its daemon is ready or adopted, reconnects while the daemon lives, and
 * closes when it exits. A daemon that finds no holder waits for one, which is what makes a Host restart around a daemon that
 * stayed up lose nothing.
 *
 * The primary's link is also how the Host delivers a completion to the main agent: it sends `notifyMainOfPickleCompletion` there.
 */
export class CompletionLinks {
  private readonly links = new Map<DaemonId, LinkEntry>();
  private stopped = false;

  constructor(private readonly options: CompletionLinksOptions) {}

  /** Opens a link to every live daemon that has none and closes the links of daemons that are gone. Call when a daemon became ready or exited. */
  sync(): void {
    if (this.stopped) return;
    const wanted = new Map<DaemonId, () => number | undefined>();
    const { topology } = this.options;
    if (topology.primaryPort() !== undefined) wanted.set(PRIMARY_DAEMON, () => topology.primaryPort());
    for (const child of topology.liveChildren()) {
      wanted.set(childDaemonId(child.sessionId, child.generation), () => {
        const current = topology.childFor(child.sessionId);
        return current?.generation === child.generation ? current.port : undefined;
      });
    }
    for (const [daemon, entry] of this.links) {
      if (wanted.has(daemon)) continue;
      this.close(entry);
      this.links.delete(daemon);
    }
    for (const [daemon, resolvePort] of wanted) if (!this.links.has(daemon)) this.open(daemon, resolvePort);
  }

  stop(): void {
    this.stopped = true;
    for (const entry of this.links.values()) this.close(entry);
    this.links.clear();
  }

  /**
   * Delivers a completion to the main agent: the primary accepted it, or it refused and says why. It waits for the primary's link
   * while it is not connected, within the delivery bound; the caller does not try again.
   */
  async deliverMain(completion: PickleCompletion): Promise<void> {
    const deadline = Date.now() + (this.options.mainDeliveryTimeoutMs ?? DEFAULT_MAIN_DELIVERY_TIMEOUT_MS);
    const entry = await this.primaryEntryWhenReady(deadline);
    await this.sendCommand(entry, {
      type: "notifyMainOfPickleCompletion",
      sessionId: completion.sessionId,
      prompt: completion.prompt,
      ...(completion.cwd !== undefined ? { cwd: completion.cwd } : {}),
      completionId: completion.completionId,
      title: completion.title,
      status: completion.status,
      ...(completion.summary !== undefined ? { summary: completion.summary } : {}),
      notifyMainOnCompletion: completion.notifyMainOnCompletion,
      notifyMacOSOnCompletion: completion.notifyMacOSOnCompletion,
    }, Math.max(deadline - Date.now(), 1));
  }

  private open(daemon: DaemonId, resolvePort: () => number | undefined): void {
    const entry: LinkEntry = {
      link: new UpstreamLink({
        daemon,
        connector: this.options.connector,
        resolvePort,
        ...(this.options.backoff ? { backoff: this.options.backoff } : {}),
        onReady: () => {
          this.write(entry, { type: "registerAppCapabilities", capabilities: ["pickleCompletion"], profile: "core" });
          for (const resolve of entry.readyWaiters.splice(0)) resolve();
        },
        onMessage: (text) => this.read(entry, text),
        onDown: () => this.failPending(entry, "The Host's connection to the daemon closed."),
      }),
      pending: new Map(),
      readyWaiters: [],
      commandCount: 0,
    };
    this.links.set(daemon, entry);
    entry.link.start();
  }

  private close(entry: LinkEntry): void {
    entry.link.stop();
    this.failPending(entry, "The daemon exited.");
    for (const resolve of entry.readyWaiters.splice(0)) resolve();
  }

  private failPending(entry: LinkEntry, message: string): void {
    for (const [id, pending] of entry.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
      entry.pending.delete(id);
    }
  }

  private write(entry: LinkEntry, body: Record<string, unknown>): string {
    entry.commandCount += 1;
    const id = `host-completion-${entry.link.daemon}-${entry.commandCount}`;
    entry.link.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    return id;
  }

  private sendCommand(entry: LinkEntry, body: Record<string, unknown>, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!entry.link.ready) {
        reject(new Error("The Host is not connected to the primary."));
        return;
      }
      const id = this.write(entry, body);
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(new Error("The primary did not answer in time."));
      }, timeoutMs);
      timer.unref?.();
      entry.pending.set(id, { resolve, reject, timer });
    });
  }

  private async primaryEntryWhenReady(deadline: number): Promise<LinkEntry> {
    for (;;) {
      const entry = this.links.get(PRIMARY_DAEMON);
      if (entry?.link.ready) return entry;
      const remaining = deadline - Date.now();
      if (this.stopped || remaining <= 0) throw new Error("The Host is not connected to the primary.");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 250));
        timer.unref?.();
        entry?.readyWaiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  private read(entry: LinkEntry, text: string): void {
    if (text.includes('"type":"pickleCompletionRequested"')) this.readRequest(entry, text);
    else if (entry.pending.size > 0 && (text.includes('"type":"ack"') || text.includes('"type":"error"'))) this.readReply(entry, text);
  }

  private readReply(entry: LinkEntry, text: string): void {
    let frame: { type?: unknown; commandId?: unknown; message?: unknown };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (typeof frame.commandId !== "string") return;
    const pending = entry.pending.get(frame.commandId);
    if (!pending) return;
    entry.pending.delete(frame.commandId);
    clearTimeout(pending.timer);
    if (frame.type === "ack") pending.resolve();
    else pending.reject(new Error(typeof frame.message === "string" && frame.message ? frame.message : "The primary refused the completion."));
  }

  private readRequest(entry: LinkEntry, text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (frame.type !== "pickleCompletionRequested" || typeof frame.requestId !== "string") return;
    const requestId = frame.requestId;
    const completion = completionFrom(frame);
    if (!completion) {
      this.write(entry, { type: "completePickleCompletion", requestId, errorMessage: "The completion request is not complete." });
      return;
    }
    void this.options.route(completion).then(
      () => { this.write(entry, { type: "completePickleCompletion", requestId }); },
      (error: unknown) => { this.write(entry, { type: "completePickleCompletion", requestId, errorMessage: error instanceof Error && error.message ? error.message : "The completion could not be delivered." }); },
    );
  }
}

function completionFrom(frame: Record<string, unknown>): PickleCompletion | undefined {
  const { sessionId, prompt, completionId, title, cwd, summary } = frame;
  if (typeof sessionId !== "string" || typeof prompt !== "string" || typeof completionId !== "string" || typeof title !== "string") return undefined;
  if (frame.status !== "completed") return undefined;
  return {
    sessionId,
    prompt,
    completionId,
    title,
    status: "completed",
    ...(typeof cwd === "string" ? { cwd } : {}),
    ...(typeof summary === "string" ? { summary } : {}),
    notifyMainOnCompletion: frame.notifyMainOnCompletion === true,
    notifyMacOSOnCompletion: frame.notifyMacOSOnCompletion === true,
  };
}
