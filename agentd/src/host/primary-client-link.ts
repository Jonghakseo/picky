import { PROTOCOL_VERSION } from "../protocol-base.js";
import { MeetingSummaryResultSchema, type MeetingSummaryRequest, type MeetingSummaryResult } from "../domain/meeting.js";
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

/** A model call over a long transcript; bounded so that a stuck primary cannot hold a meeting in `summarizing` forever. */
export const DEFAULT_MEETING_SUMMARY_TIMEOUT_MS = 180_000;

interface PendingMeetingSummary {
  resolve: (result: MeetingSummaryResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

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
  /** How long `summarizeMeeting` waits for the primary's answer. */
  meetingSummaryTimeoutMs?: number;
  backoff?: BackoffOptions;
}

/**
 * The Host's one client connection to the primary (docs/multi-platform-plan.md 6.7, step 2f). On every connection it registers as
 * a core client holding `pickleCreation` (the primary asks this holder to create a Pickle in a child daemon of its own and gets the
 * answer back as `completePickleCreation`), and it keeps the core settings that decide how a new Pickle's child starts: it asks for
 * the current snapshot and then keeps the newest broadcast, so a change made after the Host started reaches the next child. It
 * ignores every other frame the primary broadcasts. The link reconnects by itself while the primary is alive; a primary that
 * restarts is asked again on its new connection. It also carries the meeting summarizer's requests (`summarizeMeeting`). The write-lease commands travel on `PrimaryLeaseClient`, which stays separate.
 */
export class PrimaryClientLink implements PickleAgentSettingsSource {
  private readonly link: UpstreamLink;
  private latest: PickleAgentSettings | undefined;
  private defaultCwd: string | undefined;
  /** Set once the unreadable defaults were logged, cleared when they are read again, so an outage is one line. */
  private defaultsUnreadableLogged = false;
  private waiters: Array<() => void> = [];
  private readonly summaries = new Map<string, PendingMeetingSummary>();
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
      onDown: () => this.connectionLost("The connection to the primary closed before it answered."),
    });
  }

  /** Opens the connection. Call when the primary is ready; calling it again changes nothing. */
  start(): void {
    this.link.start();
  }

  stop(): void {
    this.link.stop();
    this.connectionLost("The connection to the primary was stopped before it answered.");
  }

  /**
   * Asks the primary to turn a meeting transcript into notes and resolves with the validated result (docs/meeting-mode-implementation.md, unit T3).
   * Rejects at once when there is no connection to the primary, when the connection drops before the answer, when the primary answers
   * `ok: false` or something that is not a `MeetingSummaryResult`, and after `meetingSummaryTimeoutMs`. The primary has no way to cancel
   * a call; an aborted request only stops waiting for it.
   */
  summarizeMeeting(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult> {
    if (signal?.aborted) return Promise.reject(new Error("The meeting summary was cancelled."));
    if (!this.link.hasSocket) return Promise.reject(new Error("The primary is not reachable, so the meeting cannot be summarized now."));
    return new Promise<MeetingSummaryResult>((resolve, reject) => {
      const id = this.nextCommandId();
      const settle = (finish: () => void): void => {
        const pending = this.summaries.get(id);
        if (!pending) return;
        this.summaries.delete(id);
        clearTimeout(pending.timer);
        pending.cleanup();
        finish();
      };
      const timeoutMs = this.options.meetingSummaryTimeoutMs ?? DEFAULT_MEETING_SUMMARY_TIMEOUT_MS;
      const timer = setTimeout(() => settle(() => reject(new Error(`The primary did not answer the meeting summary within ${Math.round(timeoutMs / 1000)} seconds.`))), timeoutMs);
      timer.unref?.();
      const onAbort = (): void => settle(() => reject(new Error("The meeting summary was cancelled.")));
      signal?.addEventListener("abort", onAbort, { once: true });
      this.summaries.set(id, {
        resolve: (result) => settle(() => resolve(result)),
        reject: (error) => settle(() => reject(error)),
        timer,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      // Registered before the send: an answer may arrive inside it.
      this.sendCommand({ type: "summarizeMeetingTranscript", ...request }, id);
    });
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

  private nextCommandId(): string {
    this.commandCount += 1;
    return `host-link-${this.commandCount}`;
  }

  private sendCommand(body: Record<string, unknown>, id = this.nextCommandId()): string {
    this.link.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    return id;
  }

  private read(text: string): void {
    // The primary broadcasts every projection to this connection too; skip those without parsing them.
    if (text.includes('"type":"coreSettingsSnapshot"')) this.readSettings(text);
    else if (text.includes('"type":"pickleCreationRequested"')) this.readCreationRequest(text);
    else if (text.includes('"type":"meetingSummaryResult"')) this.readMeetingSummary(text);
  }

  private readMeetingSummary(text: string): void {
    let frame: { type?: unknown; commandId?: unknown; ok?: unknown; result?: unknown; error?: unknown };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "meetingSummaryResult" || typeof frame.commandId !== "string") return;
    const pending = this.summaries.get(frame.commandId);
    if (!pending) return;
    if (frame.ok !== true) {
      pending.reject(new Error(typeof frame.error === "string" && frame.error ? frame.error : "The primary could not summarize the meeting."));
      return;
    }
    const parsed = MeetingSummaryResultSchema.safeParse(frame.result);
    if (parsed.success) pending.resolve(parsed.data);
    else pending.reject(new Error("The primary's meeting summary was not in the expected shape."));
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

  /** The connection went down or the link stopped: settings waiters go on, and no summary will be answered on it. */
  private connectionLost(reason: string): void {
    this.release();
    for (const pending of [...this.summaries.values()]) pending.reject(new Error(reason));
  }

  private release(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }
}
