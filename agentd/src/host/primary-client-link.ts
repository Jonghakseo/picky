import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { PickleCreationRequest, PickleCreationResult } from "../application/pickle-completion-bridge.js";
import type { PickyAgentSession } from "../protocol.js";
import { PRIMARY_DAEMON } from "./session-directory.js";
import { UpstreamLink, type BackoffOptions, type UpstreamConnector } from "./upstream-link.js";

/** What new Pickles get from the user's core settings (`pickleAgent.model`, `pickleAgent.thinkingLevel`). */
export interface PickleAgentSettings {
  /** Unset when the setting is empty (the model is chosen automatically). */
  model?: string;
  /** Unset when the setting is "automatic". */
  thinkingLevel?: string;
  /** `notifications.newPicklesNotifyMainOnCompletion`; unset while the primary does not report it. */
  notifyMainOnCompletion?: boolean;
  /** `notifications.newPicklesNotifyMacOSOnCompletion`; unset while the primary does not report it. */
  notifyMacOSOnCompletion?: boolean;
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

/** The model and thinking level a snapshot names, or nothing when either key is not a string. */
function pickleAgentChoice(settings: Record<string, unknown>): PickleAgentSettings | undefined {
  const model = settings["pickleAgent.model"];
  const thinking = settings["pickleAgent.thinkingLevel"];
  if (typeof model !== "string" || typeof thinking !== "string") return undefined;
  const trimmed = model.trim();
  return { ...(trimmed ? { model: trimmed } : {}), ...(thinking !== "automatic" ? { thinkingLevel: thinking } : {}) };
}

/** The new-Pickle notification defaults a snapshot carries, or nothing when it carries neither. */
function notificationDefaults(settings: Record<string, unknown>): PickleAgentSettings | undefined {
  const notifyMain = settings["notifications.newPicklesNotifyMainOnCompletion"];
  const notifyMacOS = settings["notifications.newPicklesNotifyMacOSOnCompletion"];
  if (typeof notifyMain !== "boolean" && typeof notifyMacOS !== "boolean") return undefined;
  return {
    ...(typeof notifyMain === "boolean" ? { notifyMainOnCompletion: notifyMain } : {}),
    ...(typeof notifyMacOS === "boolean" ? { notifyMacOSOnCompletion: notifyMacOS } : {}),
  };
}

/** A local round trip. Bounded so that a primary that is busy cannot hold a Pickle's creation for long. */
export const DEFAULT_SETTINGS_REFRESH_MS = 1_000;

/** What the primary asks the Host for through `pickleCreationRequested`, without the request id the link answers by. */
export type PickleCreationHandler = (request: PickleCreationRequest & { notifyMainOnCompletion: boolean; notifyMacOSOnCompletion: boolean }) => Promise<PickleCreationResult>;

export interface PrimaryClientLinkOptions {
  connector: UpstreamConnector;
  /** The primary's port while it is ready. */
  primaryPort: () => number | undefined;
  /** Creates a Pickle the primary asked for. Without it the link registers no creation capability. */
  createPickle?: PickleCreationHandler;
  /** The user's default Pickle folder (`pickleAgent.defaultCwd`) changed, or was reported for the first time. */
  onDefaultCwd?: (cwd: string) => void;
  /** One line for the Host's log; given the event and scalar fields only. */
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
  refreshTimeoutMs?: number;
  backoff?: BackoffOptions;
}

/**
 * The Host's one client connection to the primary (docs/multi-platform-plan.md 6.7, step 2f). On every connection it registers as
 * a core client holding `pickleCreation` (the primary asks this holder to create a Pickle in a child daemon of its own and gets the
 * answer back as `completePickleCreation`), and it keeps the core settings that decide how a new Pickle's child starts: it asks for
 * the current snapshot and then keeps the newest broadcast, so a change made after the Host started reaches the next child. It
 * ignores every other frame the primary broadcasts. The link reconnects by itself while the primary is alive; a primary that
 * restarts is asked again on its new connection. The write-lease commands travel on `PrimaryLeaseClient`, which stays separate.
 */
export class PrimaryClientLink implements PickleAgentSettingsSource {
  private readonly link: UpstreamLink;
  private latest: PickleAgentSettings | undefined;
  private defaultCwd: string | undefined;
  /** Set once the unreadable defaults were logged, cleared when they are read again, so an outage is one line. */
  private defaultsUnreadableLogged = false;
  private waiters: Array<() => void> = [];
  private commandCount = 0;

  constructor(private readonly options: PrimaryClientLinkOptions) {
    this.link = new UpstreamLink({
      daemon: PRIMARY_DAEMON,
      connector: options.connector,
      resolvePort: options.primaryPort,
      ...(options.backoff ? { backoff: options.backoff } : {}),
      onReady: () => {
        if (this.options.createPickle) this.register();
        this.ask();
      },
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
      const timer = setTimeout(() => {
        if (!this.knowsNotificationDefaults()) this.noteDefaultsUnreadable("the primary did not answer in time");
        done();
      }, this.options.refreshTimeoutMs ?? DEFAULT_SETTINGS_REFRESH_MS);
      timer.unref?.();
      function done(): void {
        clearTimeout(timer);
        resolve();
      }
      this.waiters.push(done);
      this.ask();
    });
  }

  private register(): void {
    this.sendCommand({ type: "registerAppCapabilities", capabilities: ["pickleCreation"], profile: "core" });
  }

  private ask(): void {
    this.sendCommand({ type: "getCoreSettings" });
  }

  private sendCommand(body: Record<string, unknown>): string {
    this.commandCount += 1;
    const id = `host-link-${this.commandCount}`;
    this.link.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    return id;
  }

  private read(text: string): void {
    // The primary broadcasts every projection to this connection too; skip those without parsing them.
    if (text.includes('"type":"coreSettingsSnapshot"')) this.readSettings(text);
    else if (text.includes('"type":"pickleCreationRequested"')) this.readCreationRequest(text);
  }

  private readSettings(text: string): void {
    let frame: { type?: unknown; settings?: Record<string, unknown> };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "coreSettingsSnapshot" || typeof frame.settings !== "object" || frame.settings === null) return;
    const cwd = frame.settings["pickleAgent.defaultCwd"];
    if (typeof cwd === "string" && cwd.trim() !== "" && cwd !== this.defaultCwd) {
      this.defaultCwd = cwd;
      this.options.onDefaultCwd?.(cwd);
    }
    const defaults = notificationDefaults(frame.settings);
    if (defaults) this.defaultsUnreadableLogged = false;
    else this.noteDefaultsUnreadable("the settings snapshot carries none");
    // The notification defaults do not depend on the model keys: a snapshot without them still hands over the defaults, and
    // keeps the model and thinking level last read.
    const agent = pickleAgentChoice(frame.settings) ?? (defaults ? this.latestAgentChoice() : undefined);
    if (!agent) return;
    this.latest = { ...agent, ...defaults };
    this.release();
  }

  private latestAgentChoice(): PickleAgentSettings {
    return {
      ...(this.latest?.model ? { model: this.latest.model } : {}),
      ...(this.latest?.thinkingLevel ? { thinkingLevel: this.latest.thinkingLevel } : {}),
    };
  }

  private knowsNotificationDefaults(): boolean {
    return this.latest?.notifyMainOnCompletion !== undefined || this.latest?.notifyMacOSOnCompletion !== undefined;
  }

  /** A child then falls back to completion notifications off. */
  private noteDefaultsUnreadable(reason: string): void {
    if (this.defaultsUnreadableLogged) return;
    this.defaultsUnreadableLogged = true;
    this.options.log?.("new Pickle notification defaults not read; new children start with them off", { reason });
  }

  private readCreationRequest(text: string): void {
    const createPickle = this.options.createPickle;
    if (!createPickle) return;
    let frame: { type?: unknown; requestId?: unknown } & Record<string, unknown>;
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "pickleCreationRequested" || typeof frame.requestId !== "string") return;
    const requestId = frame.requestId;
    const request = {
      context: frame.context as PickleCreationRequest["context"],
      ...(typeof frame.title === "string" ? { title: frame.title } : {}),
      ...(typeof frame.instructions === "string" ? { instructions: frame.instructions } : {}),
      ...(frame.empty === true ? { empty: true as const } : {}),
      ...(typeof frame.cwd === "string" ? { cwd: frame.cwd } : {}),
      ...(typeof frame.group === "string" ? { group: frame.group } : {}),
      notifyMainOnCompletion: frame.notifyMainOnCompletion === true,
      notifyMacOSOnCompletion: frame.notifyMacOSOnCompletion === true,
    };
    void createPickle(request).then(
      (result) => this.complete(requestId, { createdSessionId: result.sessionId, title: result.title, ...(result.cwd ? { cwd: result.cwd } : {}), ...(result.session ? { session: result.session } : {}) }),
      (error: unknown) => this.complete(requestId, { errorMessage: error instanceof Error && error.message ? error.message : "The Pickle could not be created" }),
    );
  }

  private complete(requestId: string, fields: { createdSessionId?: string; title?: string; cwd?: string; session?: PickyAgentSession; errorMessage?: string }): void {
    this.sendCommand({ type: "completePickleCreation", requestId, ...fields });
  }

  private release(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }
}
