import { PROTOCOL_VERSION } from "../protocol-base.js";
import { z } from "zod";
import {
  briefingHasUserMaterial, CalendarEventSchema, MeetingBriefingResultSchema, MeetingCandidateResultSchema, MeetingSummaryResultSchema,
  type CalendarEvent, type MeetingBriefingRequest, type MeetingBriefingResult, type MeetingCandidateRequest, type MeetingCandidateResult,
  type MeetingReplyRequest, type MeetingSummaryRequest, type MeetingSummaryResult,
} from "../domain/meeting.js";
import { MeetingMaterialReadResultSchema, type MeetingMaterialReadRequest, type MeetingMaterialReadResult } from "../domain/meeting-material.js";
import type { PickleCreationRequest, PickleCreationResult } from "../application/pickle-completion-bridge.js";
import type { PickyAgentSession } from "../protocol.js";
import { PRIMARY_DAEMON } from "./session-directory.js";
import { isUnfinishedMainTaskStatus } from "../features/main-tasks/schema.js";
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

/** Listing the calendar is a REST call or a few. */
export const DEFAULT_MEETING_CALENDAR_TIMEOUT_MS = 30_000;
/** A short model call, possibly with the user's memory read first. */
export const DEFAULT_MEETING_BRIEFING_TIMEOUT_MS = 120_000;
/**
 * A briefing the user gave material for: the primary gathers with a Task first (bounded there, `BRIEFING_TASK_TIMEOUT_MS` in the briefing prompt) and falls
 * back to the short model call when that fails, so this covers both.
 */
export const DEFAULT_MEETING_BRIEFING_RESEARCH_TIMEOUT_MS = 11 * 60_000;
/** One link read by a Task in the primary (bounded there, `MATERIAL_READ_TIMEOUT_MS`), with room for its turn among the primary's workers. */
export const DEFAULT_MEETING_MATERIAL_TIMEOUT_MS = 7 * 60_000;
/** A small model call that repeats during a meeting; a slow answer is worth less than the next one. */
export const DEFAULT_MEETING_CANDIDATES_TIMEOUT_MS = 45_000;

/**
 * A virtual meeting's reply streams sentence by sentence for a few seconds. A primary that sends nothing for this long is taken as
 * gone: the reply fails and the meeting tells the user to say it again.
 */
export const DEFAULT_MEETING_REPLY_IDLE_TIMEOUT_MS = 60_000;

/** One virtual meeting reply on its way: the sentences arrive one event at a time, then its result. */
interface PendingMeetingReply {
  sentence: (index: number, text: string) => void;
  finish: (frame: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/** One request to the primary that waits for the answer event carrying its command id. */
interface PendingMeetingRequest {
  /** The answer event's type; a frame of another type with the same id is not an answer. */
  reply: string;
  /** Turns an `ok: true` frame into the result, or throws the reason it cannot be used. */
  accept: (frame: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  /** The primary's reason when it answers `ok: false`. */
  failed: string;
  /** The answer carries no `ok` (a status read): any frame of the reply type is the answer. */
  noOk?: boolean;
}

interface MeetingRequestSpec<T> {
  /** The command's type and its fields. */
  command: Record<string, unknown> & { type: string };
  reply: string;
  /** What the Host waits for, as it reads in an error: "meeting summary". */
  noun: string;
  unreachable: string;
  failed: string;
  timeoutMs: number;
  parse: (frame: Record<string, unknown>) => T | undefined;
  signal?: AbortSignal | undefined;
  noOk?: boolean;
}

const MEETING_REPLY_TYPES = ["meetingSummaryResult", "meetingCalendarEventsResult", "meetingBriefingResult", "meetingMaterialResult", "meetingCandidatesResult", "mainAgentStatus"] as const;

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
  /** How long `listMeetingCalendar`, `composeMeetingBriefing`, and `findMeetingCandidates` wait. */
  meetingCalendarTimeoutMs?: number;
  meetingBriefingTimeoutMs?: number;
  /** How long `composeMeetingBriefing` waits for a briefing the primary gathers for with a Task. */
  meetingBriefingResearchTimeoutMs?: number;
  meetingCandidatesTimeoutMs?: number;
  /** How long `readMeetingMaterial` waits. */
  meetingMaterialTimeoutMs?: number;
  /** How long `replyVirtualMeeting` waits for the next sentence or the end. */
  meetingReplyIdleTimeoutMs?: number;
  backoff?: BackoffOptions;
}

/**
 * The Host's one client connection to the primary (docs/multi-platform-plan.md 6.7, step 2f). On every connection it registers as
 * a core client holding `pickleCreation` (the primary asks this holder to create a Pickle in a child daemon of its own and gets the
 * answer back as `completePickleCreation`), and it keeps the core settings that decide how a new Pickle's child starts: it asks for
 * the current snapshot and then keeps the newest broadcast, so a change made after the Host started reaches the next child. It
 * ignores every other frame the primary broadcasts. The link reconnects by itself while the primary is alive; a primary that
 * restarts is asked again on its new connection. It also carries the meeting requests (`summarizeMeeting`, `listMeetingCalendar`, `composeMeetingBriefing`, `readMeetingMaterial`, `findMeetingCandidates`). The write-lease commands travel on `PrimaryLeaseClient`, which stays separate.
 */
export class PrimaryClientLink implements PickleAgentSettingsSource {
  private readonly link: UpstreamLink;
  private latest: PickleAgentSettings | undefined;
  private defaultCwd: string | undefined;
  private coreSettings: Record<string, unknown> | undefined;
  /** Set once the unreadable defaults were logged, cleared when they are read again, so an outage is one line. */
  private defaultsUnreadableLogged = false;
  private waiters: Array<() => void> = [];
  private readonly meetingRequests = new Map<string, PendingMeetingRequest>();
  private readonly meetingReplies = new Map<string, PendingMeetingReply>();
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
    return this.askMeeting({
      command: { type: "summarizeMeetingTranscript", ...request },
      reply: "meetingSummaryResult",
      noun: "meeting summary",
      unreachable: "The primary is not reachable, so the meeting cannot be summarized now.",
      failed: "The primary could not summarize the meeting.",
      timeoutMs: this.options.meetingSummaryTimeoutMs ?? DEFAULT_MEETING_SUMMARY_TIMEOUT_MS,
      parse: (frame) => MeetingSummaryResultSchema.safeParse(frame.result).data,
      signal,
    });
  }

  /** The primary's read of the user's primary calendar. `connected: false` means no Google calendar is connected there. Same failure rules as `summarizeMeeting`. */
  listMeetingCalendar(input: { from: string; to: string }, signal?: AbortSignal): Promise<{ connected: boolean; events: CalendarEvent[] }> {
    return this.askMeeting({
      command: { type: "listMeetingCalendarEvents", from: input.from, to: input.to },
      reply: "meetingCalendarEventsResult",
      noun: "calendar listing",
      unreachable: "The primary is not reachable, so the calendar cannot be read now.",
      failed: "The primary could not read the calendar.",
      timeoutMs: this.options.meetingCalendarTimeoutMs ?? DEFAULT_MEETING_CALENDAR_TIMEOUT_MS,
      parse: (frame) => {
        const events = z.array(CalendarEventSchema).safeParse(frame.events ?? []);
        return typeof frame.connected === "boolean" && events.success ? { connected: frame.connected, events: events.data } : undefined;
      },
      signal,
    });
  }

  /** Requests the Host handed to the primary and still waits on (meeting summaries, briefings, material reads, virtual meeting replies). */
  pendingRequests(): number {
    let pending = this.meetingReplies.size;
    for (const request of this.meetingRequests.values()) if (request.reply !== "mainAgentStatus") pending += 1;
    return pending;
  }

  /**
   * Whether the main agent is in a turn and how many of its Tasks have not ended, from the primary's `getMainAgentStatus`, for the
   * Host's `hostStatus`. Rejects when the primary is not reachable or does not answer within `timeoutMs`.
   */
  mainAgentWork(timeoutMs: number): Promise<{ mainTurnRunning: boolean; runningTasks: number }> {
    return this.askMeeting({
      command: { type: "getMainAgentStatus" },
      reply: "mainAgentStatus",
      noun: "main agent status",
      unreachable: "The primary is not reachable.",
      failed: "The primary could not report the main agent's status.",
      timeoutMs,
      noOk: true,
      parse: (frame) => {
        if (typeof frame.working !== "boolean" || !Array.isArray(frame.tasks)) return undefined;
        const mainTasks = frame.tasks.filter((task: unknown) => typeof task === "object" && task !== null && isUnfinishedMainTaskStatus(String((task as { status?: unknown }).status))).length;
        // Scheduled jobs' and meetings' Tasks run in stores of their own; a primary older than the field reports none.
        const otherTaskRuns = typeof frame.otherTaskRuns === "number" && frame.otherTaskRuns > 0 ? frame.otherTaskRuns : 0;
        return { mainTurnRunning: frame.working, runningTasks: mainTasks + otherTaskRuns };
      },
    });
  }

  composeMeetingBriefing(request: MeetingBriefingRequest, signal?: AbortSignal): Promise<MeetingBriefingResult> {
    return this.askMeeting({
      command: { type: "composeMeetingBriefing", ...request },
      reply: "meetingBriefingResult",
      noun: "meeting briefing",
      unreachable: "The primary is not reachable, so the briefing cannot be written now.",
      failed: "The primary could not write the briefing.",
      timeoutMs: briefingHasUserMaterial(request)
        ? this.options.meetingBriefingResearchTimeoutMs ?? DEFAULT_MEETING_BRIEFING_RESEARCH_TIMEOUT_MS
        : this.options.meetingBriefingTimeoutMs ?? DEFAULT_MEETING_BRIEFING_TIMEOUT_MS,
      parse: (frame) => MeetingBriefingResultSchema.safeParse(frame.result).data,
      signal,
    });
  }

  /** Rejects when the primary could not be asked or did not answer; a link that could not be read resolves with `failure`. */
  readMeetingMaterial(request: MeetingMaterialReadRequest, signal?: AbortSignal): Promise<MeetingMaterialReadResult> {
    return this.askMeeting({
      command: { type: "readMeetingMaterial", ...request },
      reply: "meetingMaterialResult",
      noun: "meeting material",
      unreachable: "The primary is not reachable, so the link cannot be read now.",
      failed: "The primary could not read the link.",
      timeoutMs: this.options.meetingMaterialTimeoutMs ?? DEFAULT_MEETING_MATERIAL_TIMEOUT_MS,
      parse: (frame) => MeetingMaterialReadResultSchema.safeParse(frame.result).data,
      signal,
    });
  }

  findMeetingCandidates(request: MeetingCandidateRequest, signal?: AbortSignal): Promise<MeetingCandidateResult> {
    return this.askMeeting({
      command: { type: "findMeetingActionCandidates", ...request },
      reply: "meetingCandidatesResult",
      noun: "action candidate search",
      unreachable: "The primary is not reachable, so action candidates cannot be found now.",
      failed: "The primary could not find action candidates.",
      timeoutMs: this.options.meetingCandidatesTimeoutMs ?? DEFAULT_MEETING_CANDIDATES_TIMEOUT_MS,
      parse: (frame) => MeetingCandidateResultSchema.safeParse(frame.result).data,
      signal,
    });
  }

  /**
   * Asks the primary for a virtual meeting's next words (`replyVirtualMeeting`) and hands each sentence to `onSentence` in order as
   * it arrives. Resolves after the primary says the reply is complete. Rejects at once when there is no connection or `signal` is
   * already aborted; when the connection drops, the primary answers `ok: false` or refuses the command (an `error` naming it), or
   * nothing arrives for `meetingReplyIdleTimeoutMs`, which also sends `cancelVirtualMeetingReply`.
   * Aborting `signal` sends `cancelVirtualMeetingReply`, which stops the model call in the primary; no sentence is handed over after
   * it, and the promise rejects with an error named `AbortError`.
   */
  replyVirtualMeeting(request: MeetingReplyRequest, onSentence: (text: string) => void, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(replyAborted());
    if (!this.link.hasSocket) return Promise.reject(new Error("The primary is not reachable, so the reply cannot be written now."));
    const idleMs = this.options.meetingReplyIdleTimeoutMs ?? DEFAULT_MEETING_REPLY_IDLE_TIMEOUT_MS;
    return new Promise<void>((resolve, reject) => {
      const id = this.nextCommandId();
      let next = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (finish: () => void): void => {
        if (!this.meetingReplies.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        finish();
      };
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          // Given up on: the model call still running in the primary is stopped too.
          if (this.meetingReplies.has(id)) this.sendCommand({ type: "cancelVirtualMeetingReply", replyId: id });
          settle(() => reject(new Error(`The primary sent nothing of the reply for ${Math.round(idleMs / 1000)} seconds.`)));
        }, idleMs);
        timer.unref?.();
      };
      const onAbort = (): void => {
        if (!this.meetingReplies.has(id)) return;
        this.sendCommand({ type: "cancelVirtualMeetingReply", replyId: id });
        settle(() => reject(replyAborted()));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.meetingReplies.set(id, {
        sentence: (index, text) => {
          // The socket keeps the order; an index already passed is a repeat.
          if (index < next) return;
          next = index + 1;
          arm();
          onSentence(text);
        },
        finish: (frame) => {
          if (frame.ok === true) settle(resolve);
          else settle(() => reject(new Error(typeof frame.error === "string" && frame.error ? frame.error : frame.cancelled === true ? "The primary cancelled the reply." : "The primary could not write the reply.")));
        },
        reject: (error) => settle(() => reject(error)),
      });
      arm();
      // Registered before the send: an answer may arrive inside it.
      this.sendCommand({ type: "replyVirtualMeeting", ...request }, id);
    });
  }

  /**
   * Sends one command to the primary and waits for the answer event that names it. Rejects at once when there is no connection or the
   * signal is already aborted, when the connection drops before the answer, when the primary answers `ok: false` or something `parse`
   * refuses, and after `timeoutMs`. The primary has no way to cancel a call; an aborted request only stops waiting for it.
   */
  private askMeeting<T>(spec: MeetingRequestSpec<T>): Promise<T> {
    if (spec.signal?.aborted) return Promise.reject(new Error(`The ${spec.noun} was cancelled.`));
    if (!this.link.hasSocket) return Promise.reject(new Error(spec.unreachable));
    return new Promise<T>((resolve, reject) => {
      const id = this.nextCommandId();
      const settle = (finish: () => void): void => {
        if (!this.meetingRequests.delete(id)) return;
        clearTimeout(timer);
        spec.signal?.removeEventListener("abort", onAbort);
        finish();
      };
      const timer = setTimeout(() => settle(() => reject(new Error(`The primary did not answer the ${spec.noun} within ${Math.round(spec.timeoutMs / 1000)} seconds.`))), spec.timeoutMs);
      timer.unref?.();
      const onAbort = (): void => settle(() => reject(new Error(`The ${spec.noun} was cancelled.`)));
      spec.signal?.addEventListener("abort", onAbort, { once: true });
      this.meetingRequests.set(id, {
        reply: spec.reply,
        failed: spec.failed,
        ...(spec.noOk ? { noOk: true } : {}),
        accept: (frame) => {
          const result = spec.parse(frame);
          if (result === undefined) settle(() => reject(new Error(`The primary's ${spec.noun} was not in the expected shape.`)));
          else settle(() => resolve(result));
        },
        reject: (error) => settle(() => reject(error)),
      });
      // Registered before the send: an answer may arrive inside it.
      this.sendCommand(spec.command, id);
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

  /** Every core setting as the primary last reported it, asked again first (`refresh`). */
  async readCoreSettings(): Promise<Record<string, unknown> | undefined> {
    await this.refresh();
    return this.coreSettings;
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
    else if (MEETING_REPLY_TYPES.some((type) => text.includes(`"type":"${type}"`))) this.readMeetingReply(text);
    else if (text.includes('"type":"virtualMeetingReply')) this.readVirtualMeetingReply(text);
    else if (text.includes('"type":"error"')) this.readError(text);
  }

  /** The primary refused a command: a virtual meeting reply it names fails now instead of after the idle limit. */
  private readError(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "error" || typeof frame.commandId !== "string") return;
    const pending = this.meetingReplies.get(frame.commandId);
    if (!pending) return;
    pending.reject(new Error(typeof frame.message === "string" && frame.message ? `The primary refused the reply: ${frame.message}` : "The primary refused the reply."));
  }

  private readVirtualMeetingReply(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    const pending = typeof frame.commandId === "string" ? this.meetingReplies.get(frame.commandId) : undefined;
    if (!pending) return;
    if (frame.type === "virtualMeetingReplySentence" && typeof frame.index === "number" && typeof frame.text === "string") pending.sentence(frame.index, frame.text);
    else if (frame.type === "virtualMeetingReplyResult") pending.finish(frame);
  }

  private readMeetingReply(text: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (typeof frame.commandId !== "string") return;
    const pending = this.meetingRequests.get(frame.commandId);
    if (!pending || frame.type !== pending.reply) return;
    if (pending.noOk !== true && frame.ok !== true) pending.reject(new Error(typeof frame.error === "string" && frame.error ? frame.error : pending.failed));
    else pending.accept(frame);
  }

  private readSettings(text: string): void {
    let frame: { type?: unknown; settings?: Record<string, unknown> };
    try {
      frame = JSON.parse(text) as typeof frame;
    } catch {
      return;
    }
    if (frame.type !== "coreSettingsSnapshot" || typeof frame.settings !== "object" || frame.settings === null) return;
    this.coreSettings = frame.settings;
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

  /** The connection went down or the link stopped: settings waiters go on, and no meeting request will be answered on it. */
  private connectionLost(reason: string): void {
    this.release();
    for (const pending of [...this.meetingRequests.values()]) pending.reject(new Error(reason));
    for (const pending of [...this.meetingReplies.values()]) pending.reject(new Error(reason));
  }

  private release(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }
}

function replyAborted(): Error {
  const error = new Error("The virtual meeting reply was cancelled.");
  error.name = "AbortError";
  return error;
}
