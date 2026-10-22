import { PROTOCOL_VERSION } from "../protocol-base.js";
import { PRIMARY_DAEMON } from "./session-directory.js";
import { UpstreamLink, type BackoffOptions, type UpstreamConnector } from "./upstream-link.js";

/** What new Pickles get from the user's core settings (`pickleAgent.model`, `pickleAgent.thinkingLevel`). */
export interface PickleAgentSettings {
  /** Unset when the setting is empty (the model is chosen automatically). */
  model?: string;
  /** Unset when the setting is "automatic". */
  thinkingLevel?: string;
}

/** Where the supervisor reads the settings a new Pickle's child starts with. */
export interface PickleAgentSettingsSource {
  /** The newest settings the primary reported, or nothing until it has reported once. */
  current(): PickleAgentSettings | undefined;
  /**
   * Asks the primary again and resolves once it has answered, or after a short bound; at once when there is no
   * connection to it. It never rejects: a primary that does not answer leaves `current()` as it was, which is what a
   * spawn then uses.
   */
  refresh(): Promise<void>;
}

/** A local round trip. Bounded so that a primary that is busy cannot hold a Pickle's creation for long. */
export const DEFAULT_SETTINGS_REFRESH_MS = 1_000;

export interface PrimaryPickleAgentSettingsOptions {
  connector: UpstreamConnector;
  /** The primary's port while it is ready. */
  primaryPort: () => number | undefined;
  refreshTimeoutMs?: number;
  backoff?: BackoffOptions;
}

/**
 * The Host's own connection to the primary for the core settings that decide how a new Pickle's child starts
 * (docs/multi-platform-plan.md 6.7, step 2f). It is not a client: it never registers capabilities and ignores every
 * frame except `coreSettingsSnapshot`. On every connection it asks for the current snapshot and then keeps the newest
 * broadcast, so a change made after the Host started reaches the next child. The link reconnects by itself while the
 * primary is alive; a primary that restarts is asked again on its new connection.
 */
export class PrimaryPickleAgentSettings implements PickleAgentSettingsSource {
  private readonly link: UpstreamLink;
  private latest: PickleAgentSettings | undefined;
  private waiters: Array<() => void> = [];
  private commandCount = 0;

  constructor(private readonly options: PrimaryPickleAgentSettingsOptions) {
    this.link = new UpstreamLink({
      daemon: PRIMARY_DAEMON,
      connector: options.connector,
      resolvePort: options.primaryPort,
      ...(options.backoff ? { backoff: options.backoff } : {}),
      onReady: () => this.ask(),
      onMessage: (text) => this.read(text),
      onDown: () => this.release(),
    });
  }

  /** Opens the connection. Call when the primary is ready; calling it again changes nothing. */
  start(): void {
    this.link.start();
  }

  stop(): void {
    this.link.stop();
    this.release();
  }

  current(): PickleAgentSettings | undefined {
    return this.latest;
  }

  refresh(): Promise<void> {
    // A connection that is still opening answers once it is up (the link asks on `hello`); with none there is nothing to wait for.
    if (!this.link.hasSocket) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, this.options.refreshTimeoutMs ?? DEFAULT_SETTINGS_REFRESH_MS);
      timer.unref?.();
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      this.waiters.push(done);
      this.ask();
    });
  }

  private ask(): void {
    this.commandCount += 1;
    this.link.send(JSON.stringify({ id: `host-settings-${this.commandCount}`, protocolVersion: PROTOCOL_VERSION, type: "getCoreSettings" }));
  }

  private read(text: string): void {
    // The primary broadcasts every projection to this connection too; skip those without parsing them.
    if (!text.includes('"type":"coreSettingsSnapshot"')) return;
    let frame: { type?: unknown; settings?: Record<string, unknown> };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "coreSettingsSnapshot" || typeof frame.settings !== "object" || frame.settings === null) return;
    const model = frame.settings["pickleAgent.model"];
    const thinking = frame.settings["pickleAgent.thinkingLevel"];
    if (typeof model !== "string" || typeof thinking !== "string") return;
    const trimmed = model.trim();
    this.latest = {
      ...(trimmed ? { model: trimmed } : {}),
      ...(thinking !== "automatic" ? { thinkingLevel: thinking } : {}),
    };
    this.release();
  }

  private release(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }
}
