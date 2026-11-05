import { randomUUID } from "node:crypto";
import { type Stats } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import type {
  MeetingAction,
  MeetingActionKind,
  MeetingAttendee,
  MeetingAudioRole,
  MeetingBriefer,
  MeetingCalendar,
  MeetingCandidateFinder,
  MeetingDetail,
  MeetingEvent,
  MeetingSearchHit,
  MeetingSegment,
  MeetingSettings,
  MeetingSummarizer,
  MeetingSummary,
  MeetingSummaryResult,
  MeetingTranscriptRun,
  MeetingVoiceName,
} from "../domain/meeting.js";
import { meetingAttendees, otherAttendees } from "../domain/meeting.js";
import type { LogField } from "../local-log.js";
import {
  copyOriginal,
  createMeetingFolder,
  hashFile,
  IMPORT_EXTENSIONS,
  isInsideFolder,
  meetingFolder,
  removeLeftoverCopies,
  removeMeetingFolder,
  TEXT_IMPORT_EXTENSIONS,
  type MeetingFolder,
} from "./meeting-folders.js";
import {
  defaultMeetingTitle,
  handoffInstructions,
  handoffTitle,
  HANDOFF_CONTEXT_MAX_CHARS,
  movedMeetingStart,
  HANDOFF_CONTEXT_WINDOW_MS,
  titleFromFileName,
  transcriptionVocabulary,
  transcriptText,
  type HandoffAction,
} from "./meeting-policy.js";
import { MeetingError } from "./meeting-error.js";
import { longestDuration, toAction, toEvent, toRun } from "./meeting-mappers.js";
import { contextTerms, meetingContext } from "../domain/meeting-context.js";
import { appendMemoLine, MEETING_MEMO_MAX_CHARS, meetingMemo, memoLine, mergeMemo } from "../domain/meeting-memo.js";
import { MeetingPlanner, meetingSource, type CalendarListing, type CalendarSyncResult, type MeetingMailbox } from "./meeting-planning.js";
import type { MeetingCommand } from "./meeting-protocol.js";
import { MEETING_WORKER_COMMAND_TYPES } from "./meeting-protocol.js";
import { flagUnclearSegments, readableSegments, type UnclearTextContext } from "./meeting-transcript-quality.js";
import { RemoteTurnOrigins } from "./remote-turn-origins.js";
import { decodeTranscriptBytes, MAX_TEXT_TRANSCRIPT_BYTES, parseTranscriptText, TranscriptTextError, type ParsedTranscript } from "./meeting-transcript-text.js";
import {
  type MeetingActionRecord,
  type MeetingAudioRecord,
  type MeetingEventRecord,
  type MeetingPatch,
  type MeetingRecord,
  type MeetingStore,
  type TranscriptRunRecord,
} from "./meeting-store.js";

export { MeetingError };
export type { CalendarSyncResult, MeetingMailbox };

export interface MeetingsSnapshot {
  revision: number;
  meetings: MeetingSummary[];
  settings: MeetingSettings;
}

/** One session connection that registered `meetings`. */
export interface MeetingsClient {
  sendMeetingsSnapshot(snapshot: MeetingsSnapshot): void;
}

/** The one connection that registered `meetingWorker`: the Host sends it the capture and transcription work. `event` has no envelope yet. */
export interface MeetingWorkerClient {
  sendWorkerEvent(event: Record<string, unknown>): void;
}

/** Who sent a command, as far as the Host can tell. */
export interface MeetingCommandContext {
  /**
   * The command came from the phone: the connection is a phone's (a gateway client), or the Picky session that sent it through the CLI
   * is working on a turn that began on the phone. Either way it may not start Mac capture.
   */
  remote?: boolean;
  /** The worker connection the command came from, when it registered as one. */
  worker?: MeetingWorkerClient;
}

/** The fields of `meetingCommandResult` a command fills in. */
export interface MeetingCommandResult {
  meeting?: MeetingDetail;
  meetings?: MeetingSummary[];
  segments?: MeetingSegment[];
  /** `getMeetingTranscript`: who the run's voices are. */
  voiceNames?: MeetingVoiceName[];
  hits?: MeetingSearchHit[];
  actions?: MeetingAction[];
  settings?: MeetingSettings;
  pickles?: Array<{ numbers: number[]; sessionId: string }>;
  duplicate?: boolean;
  /** `syncMeetingCalendar`: what the sync did. */
  calendar?: CalendarSyncResult;
  /** `listCalendarEvents`: the calendar's events in the range. */
  calendarEvents?: CalendarListing;
}

/** How the Host starts a Pickle for meeting actions (`PickleCreator.create` in the real Host). */
export interface MeetingPickles {
  create(request: { title: string; instructions: string; cwd: string }): Promise<{ sessionId: string }>;
  /** The folder a Pickle starts in when the command names none. */
  defaultCwd(): string;
}

export interface MeetingServiceOptions {
  store: MeetingStore;
  /** `<appSupportDir>/Host/meetings`. */
  rootDir: string;
  summarizer: MeetingSummarizer;
  mailbox: MeetingMailbox;
  pickles: MeetingPickles;
  /** Step 2 links to the primary: the calendar sync, the briefing writer, and the live candidate finder. Without one, that part does nothing. */
  calendar?: MeetingCalendar;
  briefer?: MeetingBriefer;
  candidateFinder?: MeetingCandidateFinder;
  /** How often the calendar is read while the Host runs. */
  syncIntervalMs?: number;
  now?: () => number;
  idFactory?: () => string;
  /** Longest wait between checks for a Groq wait or a scheduled summary that came due. Short checks against the wall clock survive the Mac sleeping, as the mailbox's do. */
  checkIntervalMs?: number;
  /** How long a summary asked for by naming a voice waits for the next naming (`setMeetingVoiceName`). */
  voiceNameSummaryDelayMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const SEARCH_LIMIT = 200;
const SETTING_KEYS: ReadonlyArray<keyof MeetingSettings> = ["transcriber", "calendarSync", "briefings", "briefingLeadMinutes", "detectCalls", "liveCandidates"];
/** The transcriber of a run read from an imported text transcript. */
const TEXT_TRANSCRIBER = "file";
/** The `host_meta` key of the one-time pass that marks unclear lines in transcripts stored before the policy existed. */
const UNCLEAR_TEXT_PASS_KEY = "meeting-unclear-text-pass-v1";
/**
 * Naming the voices of a meeting is usually several namings in a row, and the primary cannot cancel a summary it started, so each
 * naming would cost a whole summary. The notes are written again once the namings stop for this long, or sooner when the app says
 * the user left the transcript (`summarizeMeeting` with `scheduledOnly`).
 */
const VOICE_NAME_SUMMARY_DELAY_MS = 60_000;

const iso = (ms: number): string => new Date(ms).toISOString();

/** A meeting whose notes can be written again from its transcript: it has notes or failed writing them, or is writing them now. */
const canSummarizeAgain = (record: MeetingRecord): boolean =>
  record.visibleRunId !== undefined && (record.status === "ready" || record.status === "failed" || record.status === "summarizing");

const normalizeTitle = (title: string): string => title.replace(/\s+/g, " ").trim().toLowerCase();

/** Every command but the handoff, the import, the calendar sync, and the briefing runs inside the line of changes (those do their slow work outside it). */
type LineCommandType = Exclude<MeetingCommand["type"], "handOffMeetingActions" | "importMeeting" | "syncMeetingCalendar" | "listCalendarEvents" | "writeMeetingBriefing">;

interface PendingSummary {
  token: number;
  controller: AbortController;
}

/**
 * The Host's meetings (docs/meeting-mode-plan.md, docs/meeting-mode-implementation.md): the single writer of the meeting rows in
 * `picky.db` and the meeting folders. Every user-facing change is one of the commands in `meeting-protocol.ts`; the Mac app is the
 * worker that records and transcribes. Changes run one at a time and are published to the clients that registered `meetings` after
 * each; the slow parts (the summary, creating Pickles) run outside that line and come back through it.
 *
 * The rules of plan 4.7 live here: one capture at a time; a `generation` per meeting, raised when a recording starts and when it is
 * transcribed again, so a late report is dropped; `waitingApp` while no worker is registered; no capture started from a phone; an
 * action is claimed (`handing`) at the moment it is handed off, goes back to `open` with a reason when its Pickle cannot be made or is
 * deleted; a summary again only replaces `open` actions; a recording is never deleted.
 */
export class MeetingService {
  private readonly clients = new Set<MeetingsClient>();
  private worker: MeetingWorkerClient | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private dirty = false;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private summaryCounter = 0;
  private readonly summaries = new Map<string, PendingSummary>();
  /**
   * Summaries a voice naming asked for, by meeting, with the time they run (`VOICE_NAME_SUMMARY_DELAY_MS`). Kept in memory: after a
   * Host restart the notes keep the names they had until the user names a voice again or asks for a summary.
   */
  private readonly scheduledSummaries = new Map<string, number>();
  /** Imports that are hashing or copying, by the file's hash: a second import of the same content waits for the first instead of copying it again. */
  private readonly imports = new Map<string, Promise<unknown>>();
  /** Where each Picky session's current turn began (the phone or the Mac), as far as the Host saw its input (`remote-turn-origins.ts`). */
  readonly remoteTurns = new RemoteTurnOrigins();
  /**
   * Runs asked to finish their Groq transcript with Apple (`finishMeetingTranscriptWithApple`). The run's transcriber must stay a value the
   * contract allows (`apple` or `groq:<model>`, no mixed form), so when the remainder completes the run and the meeting are relabeled `apple`:
   * the smallest honest representation, since the Mac finished the transcript. Kept in memory: after a Host restart the open run is asked
   * again from the start without the remainder and keeps its Groq label.
   */
  private readonly appleRemainderRuns = new Set<string>();
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly checkIntervalMs: number;
  private readonly voiceNameSummaryDelayMs: number;
  /** The calendar sync, briefings, automatic recording, and live candidates (plan 4.1, 4.2). */
  private readonly planner: MeetingPlanner;

  constructor(private readonly options: MeetingServiceOptions) {
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => `m_${randomUUID().replace(/-/g, "").slice(0, 10)}`);
    this.checkIntervalMs = options.checkIntervalMs ?? 15_000;
    this.voiceNameSummaryDelayMs = options.voiceNameSummaryDelayMs ?? VOICE_NAME_SUMMARY_DELAY_MS;
    this.planner = new MeetingPlanner({
      store: options.store,
      mailbox: options.mailbox,
      calendar: options.calendar,
      briefer: options.briefer,
      candidateFinder: options.candidateFinder,
      now: this.now,
      checkIntervalMs: this.checkIntervalMs,
      syncIntervalMs: options.syncIntervalMs,
      log: options.log,
      port: {
        line: (work) => this.serialize(work),
        patch: (record, patch) => this.patch(record, patch),
        changed: () => { this.dirty = true; },
        newId: () => this.newId(),
        removeMeeting: (record, removal) => this.remove(record, removal),
        hasWorker: () => this.worker !== undefined,
        startRecording: async (record, switchRecording) => { await this.startRecording({ meetingId: record.id, switchRecording }, {}); },
      },
    });
  }

  private get store(): MeetingStore {
    return this.options.store;
  }

  // MARK: Lifecycle

  /** With no worker yet, whatever waited on the app waits for it; a summary the last Host run did not finish is failed so a button can retry it. */
  start(): void {
    this.stopped = false;
    void this.serialize(async () => {
      for (const record of this.store.meetingsWithStatus("transcribing")) this.setWaitingForApp(record);
      for (const record of this.store.meetingsWithStatus("summarizing")) {
        this.patch(record, { status: "failed", failure: "The Host stopped before the notes were written. Summarize again." });
      }
      this.releaseInterruptedHandoffs();
      this.cleanStoredTranscripts();
      await removeLeftoverCopies(this.options.rootDir);
      this.scheduleCheck();
    });
    this.planner.start();
  }

  /** What the unclear-text policy compares a transcript with: the names its prompt carried and the titles the meeting has. */
  private unclearContext(record: MeetingRecord): UnclearTextContext {
    const event = this.store.getEvent(record.id);
    return {
      vocabulary: transcriptionVocabulary(meetingAttendees(record.attendees, event).map((attendee) => attendee.name), contextTerms(record.context)),
      titles: [record.title, ...(event ? [event.title] : [])],
    };
  }

  /**
   * One time, at the first start after this policy shipped: the finished transcripts already stored get the same marks a new run gets, so a
   * meeting transcribed before it is cleaned without transcribing again. A text import is the user's own words and is left alone. Nothing is
   * summarized again here; the notes stay as they were until the user asks.
   */
  private cleanStoredTranscripts(): void {
    if (this.store.hasHostStep(UNCLEAR_TEXT_PASS_KEY)) return;
    this.store.transaction(() => {
      for (const run of this.store.doneAudioRuns(TEXT_TRANSCRIBER)) {
        const record = this.store.getMeeting(run.meetingId);
        if (!record) continue;
        const stored = this.store.segments(run.id);
        const flagged = flagUnclearSegments(stored, this.unclearContext(record));
        if (JSON.stringify(flagged) !== JSON.stringify(stored)) this.store.replaceSegments(run.id, flagged);
      }
      this.store.recordHostStep(UNCLEAR_TEXT_PASS_KEY);
    });
    this.dirty = true;
  }

  /** A handoff claims actions (`handing`) and makes its Pickles outside the line; a Host that stopped in between never finishes it, so those actions are offered again. */
  private releaseInterruptedHandoffs(): void {
    const at = this.now();
    const meetings = new Set<string>();
    this.store.transaction(() => {
      for (const action of this.store.handingActions()) {
        const { pickleSessionId: _pickle, ...rest } = action;
        this.store.saveAction({ ...rest, status: "open", reason: "Picky restarted before the Pickle could be created.", updatedAt: at });
        meetings.add(action.meetingId);
      }
    });
    for (const meetingId of meetings) {
      const record = this.store.getMeeting(meetingId);
      if (record) this.patch(record, {});
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.planner.stop();
    for (const pending of this.summaries.values()) pending.controller.abort();
    this.summaries.clear();
    this.scheduledSummaries.clear();
  }

  // MARK: Clients

  attach(client: MeetingsClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    client.sendMeetingsSnapshot(this.snapshot());
  }

  detach(client: MeetingsClient): void {
    this.clients.delete(client);
  }

  snapshot(): MeetingsSnapshot {
    return { revision: this.store.revision(), meetings: this.sortedSummaries(this.store.listMeetings()), settings: this.store.settings() };
  }

  /**
   * The app registered as the worker (a second registration replaces the first). It is told which meetings the Host still has as
   * being captured, so it can recover what a crash left, and gets the transcription it was missing.
   */
  attachWorker(worker: MeetingWorkerClient): void {
    this.worker = worker;
    void this.serialize(async () => {
      if (this.worker !== worker) return;
      const stale = this.store.listMeetings().filter((record) => record.status === "recording" || record.status === "paused" || record.awaitingCapture);
      if (stale.length > 0) {
        worker.sendWorkerEvent({
          type: "meetingRecoveryRequested",
          meetings: stale.map((record) => ({ meetingId: record.id, generation: record.generation, folder: this.folderOf(record.id).root })),
        });
      }
      for (const record of this.store.meetingsWithStatus("waitingApp", "transcribing")) {
        if (record.awaitingCapture) {
          if (record.status === "waitingApp") this.patch(record, { status: "transcribing", waitReason: null, waitResumeAt: null });
          continue;
        }
        // A Groq wait that has not run out stays: the clock asks again at its time.
        if (record.waitReason === "groqBudget" && record.waitResumeAt !== undefined && record.waitResumeAt > this.now()) continue;
        this.requestTranscription(record);
      }
    });
  }

  detachWorker(worker: MeetingWorkerClient): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    void this.serialize(async () => {
      if (this.worker) return;
      for (const record of this.store.meetingsWithStatus("transcribing")) {
        if (record.waitReason === "groqBudget" && record.waitResumeAt !== undefined && record.waitResumeAt > this.now()) continue;
        this.setWaitingForApp(record);
      }
    });
  }

  // MARK: Commands

  /** Applies one command. Rejects with a `MeetingError` the relay turns into the command's error. */
  handle(command: MeetingCommand, context: MeetingCommandContext = {}): Promise<MeetingCommandResult> {
    if (MEETING_WORKER_COMMAND_TYPES.has(command.type) && (context.worker === undefined || context.worker !== this.worker)) {
      return Promise.reject(new MeetingError("meetingCallerRejected", `${command.type} may be sent only by the meeting worker that registered meetingWorker.`));
    }
    // A handoff makes Pickles, which takes seconds: it claims inside the line of changes and applies inside it, but waits for the Pickles outside.
    if (command.type === "handOffMeetingActions") return this.handOff(command);
    // An import hashes and copies a file that may be gigabytes, so only its commit runs inside the line.
    if (command.type === "importMeeting") return this.importFile(command, context);
    // The calendar and the briefing writer are the primary's: they are asked outside the line, and only their results come back through it.
    if (command.type === "syncMeetingCalendar") return this.syncCalendar();
    if (command.type === "listCalendarEvents") return this.planner.listEvents(command).then((calendarEvents) => ({ calendarEvents }));
    if (command.type === "writeMeetingBriefing") return this.writeBriefing(command);
    return this.serialize(() => this.run(command, context));
  }

  private async run(command: MeetingCommand, context: MeetingCommandContext): Promise<MeetingCommandResult> {
    const handle = this.commands[command.type as LineCommandType] as (command: MeetingCommand, context: MeetingCommandContext) => MeetingCommandResult | Promise<MeetingCommandResult>;
    return handle(command, context);
  }

  /** What each command does inside the line of changes. A handoff is not here: it makes Pickles outside the line (`handOff`). */
  private readonly commands: { [K in LineCommandType]: (command: Extract<MeetingCommand, { type: K }>, context: MeetingCommandContext) => MeetingCommandResult | Promise<MeetingCommandResult> } = {
    listMeetings: (command) => ({ meetings: this.list(command) }),
    getMeeting: (command) => ({ meeting: this.detail(this.resolve(command.meetingId)) }),
    getMeetingTranscript: (command) => this.transcript(command),
    searchMeetings: (command) => ({ hits: this.searchTranscripts(command) }),

    startMeetingRecording: async (command, context) => ({ meeting: await this.startRecording(command, context) }),
    pauseMeetingRecording: (command, context) => ({ meeting: this.pauseOrResume(command.meetingId, "pause", context) }),
    resumeMeetingRecording: (command, context) => ({ meeting: this.pauseOrResume(command.meetingId, "resume", context) }),
    stopMeetingRecording: (command) => ({ meeting: this.stopRecording(command.meetingId) }),

    linkMeetingEvent: async (command) => ({ meeting: await this.linkEvent(this.resolve(command.meetingId), command.event) }),
    unlinkMeetingEvent: (command) => ({ meeting: this.unlinkEvent(this.resolve(command.meetingId)) }),
    planMeeting: async (command) => ({ meeting: await this.plan(command.event) }),
    cancelPlannedMeeting: async (command) => this.cancelPlanned(this.resolve(command.meetingId)),
    editMeeting: (command) => ({ meeting: this.edit(this.resolve(command.meetingId), command) }),

    retranscribeMeeting: (command) => ({ meeting: this.retranscribe(this.resolve(command.meetingId), command.transcriber) }),
    useMeetingTranscript: (command) => ({ meeting: this.useTranscript(this.resolve(command.meetingId), command.runId) }),
    summarizeMeeting: (command) => ({ meeting: command.scheduledOnly ? this.runScheduledSummary(this.resolve(command.meetingId)) : this.summarizeAgain(this.resolve(command.meetingId)) }),
    setMeetingVoiceName: (command) => ({ meeting: this.setVoiceName(this.resolve(command.meetingId), command) }),
    addMeetingMemo: (command) => ({ meeting: this.addMemo(this.resolve(command.meetingId), command) }),
    setMeetingContext: (command) => ({ meeting: this.patchedDetail(this.resolve(command.meetingId), { context: meetingContext(command.text) }) }),
    markMeetingNotesRead: (command) => ({ meeting: this.markNotesRead(this.resolve(command.meetingId)) }),
    setMeetingMemo: (command) => ({ meeting: this.setMemo(this.resolve(command.meetingId), command) }),
    finishMeetingTranscriptWithApple: (command) => ({ meeting: this.finishWithApple(this.resolve(command.meetingId)) }),

    listMeetingActions: (command) => ({ actions: this.actions(this.resolve(command.meetingId).id) }),
    addMeetingAction: (command) => ({ actions: this.addAction(this.resolve(command.meetingId), command) }),
    editMeetingAction: (command) => ({ actions: this.editAction(this.resolve(command.meetingId), command) }),
    setMeetingActionDone: (command) => ({ actions: this.setActionDone(this.resolve(command.meetingId), command.number, command.done) }),

    deleteMeeting: async (command) => this.deleteMeeting(this.resolve(command.meetingId)),
    deleteMeetingAudio: async (command) => ({ meeting: await this.deleteAudio(this.resolve(command.meetingId)) }),

    getMeetingSettings: () => ({ settings: this.store.settings() }),
    setMeetingSettings: async (command) => ({ settings: await this.changeSettings(command) }),
    setMeetingAutoRecord: (command, context) => ({ meeting: this.setAutoRecord(this.resolve(command.meetingId), command.on, context) }),
    reportMeetingLiveText: (command) => this.liveText(command),

    reportMeetingCapture: (command) => this.captureReport(command),
    submitMeetingTranscript: (command) => this.transcriptSubmitted(command),
    failMeetingTranscript: (command) => this.transcriptFailed(command),
  };

  private searchTranscripts(command: Extract<MeetingCommand, { type: "searchMeetings" }>): MeetingSearchHit[] {
    const meetingId = command.meetingId !== undefined ? this.resolve(command.meetingId).id : undefined;
    return this.store.search(command.query, { ...(meetingId !== undefined ? { meetingId } : {}), limit: SEARCH_LIMIT });
  }

  private async changeSettings(command: Extract<MeetingCommand, { type: "setMeetingSettings" }>): Promise<MeetingSettings> {
    const before = this.store.settings();
    // The settings are picked by name: whatever else a command carries (a caller context, a later field) never becomes a setting.
    const next: MeetingSettings = {
      transcriber: command.transcriber ?? before.transcriber,
      calendarSync: command.calendarSync ?? before.calendarSync,
      briefings: command.briefings ?? before.briefings,
      briefingLeadMinutes: command.briefingLeadMinutes ?? before.briefingLeadMinutes,
      detectCalls: command.detectCalls ?? before.detectCalls,
      liveCandidates: command.liveCandidates ?? before.liveCandidates,
    };
    if (SETTING_KEYS.every((key) => next[key] === before[key])) return before;
    this.store.saveSettings(next);
    this.dirty = true;
    // Briefings that have not arrived follow a new lead; a calendar just turned on is read at the next clock check.
    if (next.briefingLeadMinutes !== before.briefingLeadMinutes) await this.planner.leadChanged();
    if (next.calendarSync && !before.calendarSync) this.planner.syncSoon();
    return next;
  }

  private async syncCalendar(): Promise<MeetingCommandResult> {
    const calendar = await this.planner.syncNow();
    return this.serialize(() => ({ calendar, meetings: this.list({ upcoming: true }) }));
  }

  /** Writes the briefing outside the line (the primary takes seconds); the answer is the meeting as it is afterwards. */
  private async writeBriefing(command: Extract<MeetingCommand, { type: "writeMeetingBriefing" }>): Promise<MeetingCommandResult> {
    const meetingId = await this.serialize(() => this.resolve(command.meetingId).id);
    await this.planner.writeBriefing(meetingId, { automatic: false, deliverAt: command.deliverAt !== undefined ? Date.parse(command.deliverAt) : undefined });
    return this.serialize(() => ({ meeting: this.detail(this.resolve(meetingId)) }));
  }

  /** Turning it on is refused for the phone like a start: the Mac would start capturing its audio later without anyone there to see it. */
  private setAutoRecord(record: MeetingRecord, on: boolean, context: MeetingCommandContext): MeetingDetail {
    if (on && context.remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot set a meeting to record on the Mac. Set it on the Mac.");
    if (on && record.status !== "planned") throw new MeetingError("meetingWrongState", "Only a planned meeting can be set to record on its own.");
    if (record.autoRecord !== on) this.patch(record, { autoRecord: on });
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** About every two minutes while recording: the live lines go to the candidate finder, which never holds the capture. */
  private liveText(command: Extract<MeetingCommand, { type: "reportMeetingLiveText" }>): MeetingCommandResult {
    this.planner.liveText(command);
    return {};
  }

  private async cancelPlanned(record: MeetingRecord): Promise<MeetingCommandResult> {
    if (record.status !== "planned") throw new MeetingError("meetingWrongState", "Only a planned meeting can be cancelled.");
    await this.remove(record);
    return {};
  }

  private async deleteMeeting(record: MeetingRecord): Promise<MeetingCommandResult> {
    if (record.status === "recording" || record.status === "paused") {
      throw new MeetingError("meetingWrongState", "A meeting that is being recorded cannot be deleted. Stop the recording first.");
    }
    await this.remove(record);
    return {};
  }

  // MARK: Reading

  private list(command: Pick<Extract<MeetingCommand, { type: "listMeetings" }>, "since" | "upcoming" | "imported" | "limit">): MeetingSummary[] {
    const since = command.since !== undefined ? Date.parse(command.since) : undefined;
    const events = this.store.allEvents();
    let records = this.store.listMeetings();
    if (command.upcoming) records = records.filter((record) => record.status === "planned");
    if (command.imported) records = records.filter((record) => record.source === "imported");
    if (since !== undefined) records = records.filter((record) => this.sortKey(record, events.get(record.id)) > since);
    const summaries = this.sortedSummaries(records, events);
    if (command.upcoming) summaries.reverse();
    return command.limit !== undefined ? summaries.slice(0, command.limit) : summaries;
  }

  private transcript(command: Extract<MeetingCommand, { type: "getMeetingTranscript" }>): { segments: MeetingSegment[]; voiceNames?: MeetingVoiceName[] } {
    const record = this.resolve(command.meetingId);
    const run = command.runId !== undefined ? this.runOf(record, command.runId) : record.visibleRunId !== undefined ? this.store.getRun(record.visibleRunId) : undefined;
    if (run === undefined) return { segments: [] };
    const segments = this.store.segments(run.id, { ...(command.fromMs !== undefined ? { fromMs: command.fromMs } : {}), ...(command.toMs !== undefined ? { toMs: command.toMs } : {}) });
    return { segments, ...(run.voiceNames && run.voiceNames.length > 0 ? { voiceNames: run.voiceNames } : {}) };
  }

  private runOf(record: MeetingRecord, runId: string): TranscriptRunRecord {
    const run = this.store.getRun(runId);
    if (!run || run.meetingId !== record.id) throw new MeetingError("meetingNotFound", `Transcript run not found: ${runId}`);
    return run;
  }

  /** `setMeetingVoiceName`: records who the voice is, then schedules the notes to be written again when they come from this run. */
  private setVoiceName(record: MeetingRecord, command: Extract<MeetingCommand, { type: "setMeetingVoiceName" }>): MeetingDetail {
    const runId = command.runId ?? record.visibleRunId;
    if (runId === undefined) throw new MeetingError("meetingWrongState", "The meeting has no transcript yet.");
    const run = this.runOf(record, runId);
    if (!this.store.runVoices(run.id).includes(command.voice)) throw new MeetingError("meetingWrongState", `The transcript has no speaker-${command.voice}.`);
    const name = command.name?.replace(/\s+/g, " ").trim() ?? "";
    const entry: MeetingVoiceName | undefined = command.me ? { voice: command.voice, me: true } : name !== "" ? { voice: command.voice, name } : undefined;
    const before = run.voiceNames ?? [];
    const kept = before.filter((other) => other.voice !== command.voice && !(entry?.me && other.me));
    const next = (entry ? [...kept, entry] : kept).sort((a, b) => a.voice - b.voice);
    if (JSON.stringify(next) === JSON.stringify(before)) return this.detail(record);
    this.store.setRunVoiceNames(run.id, next);
    this.patch(record, {});
    const updated = this.store.getMeeting(record.id)!;
    // A summary already under way finishes with the old names; the scheduled one carries the new ones.
    if (run.id === updated.visibleRunId && canSummarizeAgain(updated)) this.scheduleSummary(updated.id);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  private actions(meetingId: string): MeetingAction[] {
    return this.store.actionsFor(meetingId).map(toAction);
  }

  /** `latest` is the most recently started recorded or imported meeting. A pasted `picky://meeting/<id>` link names its meeting. */
  private resolve(reference: string): MeetingRecord {
    const record = this.store.meetingByReference(reference);
    if (!record) throw new MeetingError("meetingNotFound", reference === "latest" ? "There is no recorded or imported meeting yet." : `Meeting not found: ${reference}`);
    return record;
  }

  private sortKey(record: MeetingRecord, event: MeetingEventRecord | undefined): number {
    return record.startedAt ?? (event ? Date.parse(event.start) : undefined) ?? record.createdAt;
  }

  /** Being captured first, then newest first. */
  private sortedSummaries(records: MeetingRecord[], events = this.store.allEvents()): MeetingSummary[] {
    const counts = this.store.actionCounts();
    const noted = this.store.meetingsWithNotes();
    const rank = (record: MeetingRecord): number => (record.status === "recording" || record.status === "paused" ? 0 : 1);
    return [...records]
      .sort((a, b) => rank(a) - rank(b) || this.sortKey(b, events.get(b.id)) - this.sortKey(a, events.get(a.id)) || b.createdAt - a.createdAt)
      .map((record) => this.summary(record, events.get(record.id), counts.get(record.id), noted.has(record.id)));
  }

  private summary(record: MeetingRecord, event: MeetingEventRecord | undefined, counts: { total: number; open: number; handing: number; running: number; done: number } | undefined, hasNotes: boolean): MeetingSummary {
    const wait = record.waitReason
      ? { reason: record.waitReason, ...(record.waitResumeAt !== undefined ? { resumeAt: iso(record.waitResumeAt) } : {}) }
      : undefined;
    return {
      id: record.id,
      title: record.title,
      source: record.source,
      status: record.status,
      ...(record.startedAt !== undefined ? { startedAt: iso(record.startedAt) } : {}),
      ...(record.endedAt !== undefined ? { endedAt: iso(record.endedAt) } : {}),
      ...(record.durationMs !== undefined ? { durationMs: record.durationMs } : {}),
      ...(event ? { event: toEvent(event) } : {}),
      attendees: meetingAttendees(record.attendees, event),
      interrupted: record.interrupted,
      ...(wait ? { wait } : {}),
      ...(record.failure !== undefined ? { failure: record.failure } : {}),
      ...(record.visibleRunId !== undefined ? { visibleRunId: record.visibleRunId } : {}),
      ...(record.transcriber !== undefined ? { transcriber: record.transcriber } : {}),
      ...(record.transcriber === TEXT_TRANSCRIBER ? { textOnly: true } : {}),
      actionCounts: counts ?? { total: 0, open: 0, handing: 0, running: 0, done: 0 },
      notesUnread: record.notesUnread,
      hasNotes,
      autoRecord: record.autoRecord,
      ...(record.briefingItemId !== undefined ? { briefingItemId: record.briefingItemId } : {}),
      liveCandidates: record.liveCandidates ?? [],
      bytes: record.bytes,
      createdAt: iso(record.createdAt),
      updatedAt: iso(record.updatedAt),
    };
  }

  private detail(record: MeetingRecord): MeetingDetail {
    const folder = this.folderOf(record.id);
    const notes = this.store.getNotes(record.id);
    const counts = this.store.actionCounts().get(record.id);
    return {
      ...this.summary(record, this.store.getEvent(record.id), counts, notes !== undefined),
      audio: this.store.audioFor(record.id).map((audio) => ({
        role: audio.role,
        path: path.join(folder.root, audio.relPath),
        bytes: audio.bytes,
        ...(audio.durationMs !== undefined ? { durationMs: audio.durationMs } : {}),
      })),
      folder: folder.root,
      ...(notes ? { notes: { summary: notes.summary, decisions: notes.decisions, runId: notes.runId, createdAt: iso(notes.createdAt) } } : {}),
      actions: this.actions(record.id),
      runs: this.store.runsFor(record.id).map(toRun),
      ...(record.memo ? { memo: record.memo } : {}),
      ...(record.context ? { context: record.context } : {}),
    };
  }

  private folderOf(meetingId: string): MeetingFolder {
    return meetingFolder(this.options.rootDir, meetingId);
  }

  // MARK: Recording

  private async startRecording(command: Pick<Extract<MeetingCommand, { type: "startMeetingRecording" }>, "meetingId" | "switchRecording" | "title" | "event">, context: MeetingCommandContext): Promise<MeetingDetail> {
    if (context.remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot start recording on the Mac. Start it on the Mac.");
    const worker = this.requireWorker();
    const now = this.now();
    let planned: MeetingRecord | undefined;
    if (command.meetingId !== undefined) {
      planned = this.resolve(command.meetingId);
      if (planned.status === "recording" || planned.status === "paused") return this.detail(planned);
      if (planned.status !== "planned") throw new MeetingError("meetingWrongState", "Only a planned meeting can start recording.");
    }
    // Before anything changes: a refused event leaves the running recording alone.
    if (command.event) await this.claimEvent(command.event, planned?.id);
    const active = this.store.activeRecording();
    if (active) {
      if (!command.switchRecording) {
        throw new MeetingError("meetingRecordingBusy", `"${active.title}" is being recorded. Stop it first, or start with switchRecording to hand it to transcription and record this one.`);
      }
      // The running meeting goes to transcription now, so the app never captures two; its tracks are reported when it finishes.
      this.beginStop(active, worker);
    }
    let record: MeetingRecord;
    if (planned) {
      if (command.event) this.store.setEvent(planned.id, command.event);
      this.patch(planned, {
        source: "recorded",
        status: "recording",
        generation: planned.generation + 1,
        startedAt: now,
        ...(command.title !== undefined ? { title: command.title, titleSet: true } : {}),
      });
      await createMeetingFolder(this.options.rootDir, planned.id);
      record = this.store.getMeeting(planned.id)!;
    } else {
      const id = this.newId();
      const title = command.title ?? command.event?.title ?? defaultMeetingTitle(now);
      record = {
        id, title, titleSet: command.title !== undefined || command.event !== undefined, source: "recorded", status: "recording", generation: 1,
        startedAt: now, bytes: 0, interrupted: false, awaitingCapture: false, nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
      };
      await createMeetingFolder(this.options.rootDir, id);
      this.store.transaction(() => {
        this.store.insertMeeting(record);
        if (command.event) this.store.setEvent(id, command.event);
      });
      this.dirty = true;
    }
    worker.sendWorkerEvent({ type: "meetingCaptureRequested", meetingId: record.id, generation: record.generation, action: "start", folder: this.folderOf(record.id).root, title: record.title });
    this.log("meeting recording requested", { meetingId: record.id });
    return this.detail(record);
  }

  private pauseOrResume(meetingId: string | undefined, action: "pause" | "resume", context: MeetingCommandContext): MeetingDetail {
    // Resuming captures the Mac's audio again, so it is refused for the phone like a start.
    if (action === "resume" && context.remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot resume recording on the Mac. Resume it on the Mac.");
    const worker = this.requireWorker();
    const record = this.activeOrNamed(meetingId);
    const target = action === "pause" ? "paused" : "recording";
    if (record.status !== "recording" && record.status !== "paused") throw new MeetingError("meetingWrongState", `The meeting is ${record.status}; only a recording meeting can be ${action}d.`);
    if (record.status === target) return this.detail(record);
    // The status follows the command at once; the worker's own `paused` and `resumed` reports only confirm it, so a late one cannot undo a newer command.
    this.patch(record, { status: target });
    worker.sendWorkerEvent({ type: "meetingCaptureRequested", meetingId: record.id, generation: record.generation, action, folder: this.folderOf(record.id).root, title: record.title });
    return this.detail(this.store.getMeeting(record.id)!);
  }

  private stopRecording(meetingId: string | undefined): MeetingDetail {
    const worker = this.requireWorker();
    const record = this.activeOrNamed(meetingId);
    if (record.status !== "recording" && record.status !== "paused") {
      if (record.awaitingCapture) return this.detail(record);
      throw new MeetingError("meetingWrongState", `The meeting is ${record.status}; it is not being recorded.`);
    }
    this.beginStop(record, worker);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** The recording is handed to transcription: its status says so now, and the tracks follow with the worker's `finished` report. */
  private beginStop(record: MeetingRecord, worker: MeetingWorkerClient): void {
    this.patch(record, { status: "transcribing", awaitingCapture: true, endedAt: this.now(), failure: null, waitReason: null, waitResumeAt: null });
    worker.sendWorkerEvent({ type: "meetingCaptureRequested", meetingId: record.id, generation: record.generation, action: "stop", folder: this.folderOf(record.id).root, title: record.title });
  }

  private activeOrNamed(meetingId: string | undefined): MeetingRecord {
    if (meetingId !== undefined) return this.resolve(meetingId);
    const active = this.store.activeRecording();
    if (!active) throw new MeetingError("meetingNotFound", "No meeting is being recorded.");
    return active;
  }

  private requireWorker(): MeetingWorkerClient {
    if (!this.worker) throw new MeetingError("meetingNoWorker", "Recording needs the Picky app to be open. Open Picky and try again.");
    return this.worker;
  }

  // MARK: Worker reports

  private async captureReport(command: Extract<MeetingCommand, { type: "reportMeetingCapture" }>): Promise<MeetingCommandResult> {
    const record = this.store.getMeeting(command.meetingId);
    if (!record || record.generation !== command.generation) {
      this.log("meeting capture report dropped", { meetingId: command.meetingId, state: command.state, reason: record ? "older generation" : "meeting deleted" });
      return {};
    }
    // A report matters only for a meeting still being captured (or stopped and waiting for its tracks). `paused` and `resumed` only confirm
    // what the command already set, so a late one cannot undo a newer command.
    if (record.status !== "recording" && record.status !== "paused" && !record.awaitingCapture) return {};
    switch (command.state) {
      case "started":
        if (command.startedAt !== undefined) this.patch(record, { startedAt: Date.parse(command.startedAt) });
        break;
      case "failed":
        this.patch(record, { status: "failed", awaitingCapture: false, failure: command.error ?? "The recording failed.", endedAt: record.endedAt ?? this.now() });
        break;
      case "finished":
        await this.captureFinished(record, command);
        break;
      case "paused":
      case "resumed":
        break;
    }
    return {};
  }

  /** The app archived the tracks: they are stored, and the meeting goes to transcription (or fails when nothing was captured). */
  private async captureFinished(record: MeetingRecord, command: Extract<MeetingCommand, { type: "reportMeetingCapture" }>): Promise<void> {
    const files = await this.checkedAudioFiles(record, command.files ?? []);
    const startedAt = command.startedAt !== undefined ? Date.parse(command.startedAt) : record.startedAt;
    const endedAt = command.endedAt !== undefined ? Date.parse(command.endedAt) : record.endedAt ?? this.now();
    const interrupted = command.interrupted === true;
    if (files.length === 0) {
      this.patch(record, { status: "failed", awaitingCapture: false, failure: "No audio was captured.", endedAt, interrupted, ...(startedAt !== undefined ? { startedAt } : {}) });
      return;
    }
    const durationMs = longestDuration(files) ?? (startedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined);
    const transcriber = record.transcriber ?? this.store.settings().transcriber;
    this.store.transaction(() => {
      this.store.clearAudio(record.id);
      for (const file of files) this.store.addAudio({ meetingId: record.id, ...file });
    });
    this.patch(record, {
      awaitingCapture: false, endedAt, interrupted, transcriber, bytes: files.reduce((sum, file) => sum + file.bytes, 0),
      ...(startedAt !== undefined ? { startedAt } : {}), ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.requestTranscription(this.store.getMeeting(record.id)!, transcriber);
  }

  /** The reported files as the Host stores them: each inside the meeting's `audio/` folder, as big as it is on disk. */
  private async checkedAudioFiles(record: MeetingRecord, reported: ReadonlyArray<{ role: MeetingAudioRole; path: string; durationMs?: number | undefined }>): Promise<Array<Omit<MeetingAudioRecord, "id" | "meetingId">>> {
    const folder = this.folderOf(record.id);
    const files: Array<Omit<MeetingAudioRecord, "id" | "meetingId">> = [];
    for (const file of reported) {
      if (!isInsideFolder(folder.audio, file.path)) throw new MeetingError("meetingInvalid", `The file is outside the meeting's audio folder: ${file.path}`);
      let bytes: number;
      try {
        bytes = (await stat(file.path)).size;
      } catch {
        throw new MeetingError("meetingInvalid", `The reported file does not exist: ${file.path}`);
      }
      files.push({ role: file.role, relPath: path.relative(folder.root, file.path), bytes, format: path.extname(file.path).slice(1), ...(file.durationMs !== undefined ? { durationMs: file.durationMs } : {}) });
    }
    return files;
  }

  private transcriptSubmitted(command: Extract<MeetingCommand, { type: "submitMeetingTranscript" }>): MeetingCommandResult {
    const record = this.openRunOf(command.meetingId, command.generation, command.runId, "transcript");
    if (!record) return {};
    const now = this.now();
    const finishedWithApple = this.appleRemainderRuns.delete(command.runId);
    this.store.transaction(() => {
      this.store.insertSegments(command.runId, flagUnclearSegments(command.segments, this.unclearContext(record)));
      this.store.updateRun(command.runId, {
        state: "done", finishedAt: now, error: null,
        ...(command.sentSeconds !== undefined ? { sentSeconds: command.sentSeconds } : {}),
        ...(finishedWithApple ? { transcriber: "apple" } : {}),
      });
    });
    this.patch(record, {
      visibleRunId: command.runId, durationMs: record.durationMs ?? command.durationMs, failure: null, waitReason: null, waitResumeAt: null,
      ...(finishedWithApple ? { transcriber: "apple" } : {}),
    });
    this.startSummary(this.store.getMeeting(record.id)!);
    return {};
  }

  private transcriptFailed(command: Extract<MeetingCommand, { type: "failMeetingTranscript" }>): MeetingCommandResult {
    const record = this.openRunOf(command.meetingId, command.generation, command.runId, "failure");
    if (!record) return {};
    this.appleRemainderRuns.delete(command.runId);
    if (command.retryAt !== undefined) {
      // Groq's share is used up: the run waits as it is, and the Host's clock asks again at the time.
      const resumeAt = Date.parse(command.retryAt);
      this.store.updateRun(command.runId, { state: "queued", error: command.error });
      this.patch(record, { status: "transcribing", waitReason: "groqBudget", waitResumeAt: resumeAt, failure: null });
      this.scheduleCheck();
      return {};
    }
    this.store.updateRun(command.runId, { state: "failed", finishedAt: this.now(), error: command.error });
    this.patch(record, { status: "failed", failure: command.error, waitReason: null, waitResumeAt: null });
    return {};
  }

  /** The meeting a worker's transcript report is for, or nothing when the report is stale: the meeting is gone, restarted, or the run is not the open one. */
  private openRunOf(meetingId: string, generation: number, runId: string, kind: string): MeetingRecord | undefined {
    const record = this.store.getMeeting(meetingId);
    const run = this.store.getRun(runId);
    if (!record || record.generation !== generation || !run || run.meetingId !== record.id || (run.state !== "queued" && run.state !== "running")) {
      this.log("meeting transcript report dropped", { meetingId, kind, reason: record ? "older generation or run" : "meeting deleted" });
      return undefined;
    }
    if (record.status !== "transcribing" && record.status !== "waitingApp") return undefined;
    return record;
  }

  // MARK: Transcription

  /** Sends the meeting's open run to the worker, or leaves it waiting for the app. `transcriber` names the run a new request makes. */
  private requestTranscription(record: MeetingRecord, transcriber?: string, remainder?: "apple"): void {
    const audio = this.store.audioFor(record.id);
    if (audio.length === 0) {
      this.patch(record, { status: "failed", failure: "The meeting has no audio to transcribe.", waitReason: null, waitResumeAt: null });
      return;
    }
    let run = this.store.openRun(record.id);
    if (!run) {
      run = { id: `run-${randomUUID().slice(0, 12)}`, meetingId: record.id, transcriber: transcriber ?? record.transcriber ?? this.store.settings().transcriber, state: "queued", createdAt: this.now() };
      this.store.insertRun(run);
    }
    if (!this.worker) {
      this.setWaitingForApp(record);
      return;
    }
    const folder = this.folderOf(record.id);
    const attendees = meetingAttendees(record.attendees, this.store.getEvent(record.id)).map((attendee) => attendee.name);
    this.store.updateRun(run.id, { state: "running" });
    if (remainder === "apple") this.appleRemainderRuns.add(run.id);
    else this.appleRemainderRuns.delete(run.id);
    this.patch(record, { status: "transcribing", waitReason: null, waitResumeAt: null, failure: null });
    this.worker.sendWorkerEvent({
      type: "meetingTranscriptionRequested",
      meetingId: record.id,
      generation: record.generation,
      runId: run.id,
      transcriber: run.transcriber,
      audio: audio.map((file) => ({ role: file.role, path: path.join(folder.root, file.relPath), bytes: file.bytes, ...(file.durationMs !== undefined ? { durationMs: file.durationMs } : {}) })),
      vocabulary: transcriptionVocabulary(attendees, contextTerms(record.context)),
      ...(remainder !== undefined ? { remainder } : {}),
    });
  }

  /**
   * The Groq run waits for its next share (`wait.groqBudget`): the worker is asked for the same run again with `remainder: "apple"`, so it
   * keeps what Groq finished and transcribes the rest on the Mac. Only while that wait lasts, and only with the app connected: the wait is
   * kept otherwise, since the request would be lost with no worker to take it.
   */
  private finishWithApple(record: MeetingRecord): MeetingDetail {
    const run = this.store.openRun(record.id);
    if (record.status !== "transcribing" || record.waitReason !== "groqBudget" || !run?.transcriber.startsWith("groq:")) {
      throw new MeetingError("meetingWrongState", "Only a transcript that waits for Groq's next share can be finished with Apple.");
    }
    if (!this.worker) throw new MeetingError("meetingNoWorker", "Finishing with Apple needs the Picky app to be open. Open Picky and try again.");
    this.patch(record, { waitReason: null, waitResumeAt: null });
    this.requestTranscription(this.store.getMeeting(record.id)!, undefined, "apple");
    return this.detail(this.store.getMeeting(record.id)!);
  }

  private setWaitingForApp(record: MeetingRecord): void {
    this.patch(record, { status: "waitingApp", waitReason: "needsApp", waitResumeAt: null });
  }

  /** Writes the notes again for the meetings whose scheduled summary came due. */
  private releaseDueSummaries(): void {
    const now = this.now();
    for (const [meetingId, dueAt] of [...this.scheduledSummaries]) {
      if (dueAt > now) continue;
      this.scheduledSummaries.delete(meetingId);
      const record = this.store.getMeeting(meetingId);
      if (record && canSummarizeAgain(record)) this.startSummary(record);
    }
  }

  /** Asks again for the meetings whose Groq wait ran out. */
  private releaseDueWaits(): void {
    const now = this.now();
    for (const record of this.store.groqWaits()) {
      if (record.waitResumeAt === undefined || record.waitResumeAt > now) continue;
      if (record.status !== "transcribing") continue;
      this.patch(record, { waitReason: null, waitResumeAt: null });
      this.requestTranscription(this.store.getMeeting(record.id)!);
    }
  }

  private scheduleCheck(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const dues = [this.store.groqWaits()[0]?.waitResumeAt, ...this.scheduledSummaries.values()].filter((at): at is number => at !== undefined);
    if (dues.length === 0) return;
    const next = Math.min(...dues);
    const wait = Math.min(this.checkIntervalMs, Math.max(0, next - this.now()));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.serialize(async () => {
        this.releaseDueWaits();
        this.releaseDueSummaries();
        this.scheduleCheck();
      });
    }, wait);
    this.timer.unref?.();
  }

  private retranscribe(record: MeetingRecord, transcriber: string): MeetingDetail {
    if (record.transcriber === TEXT_TRANSCRIBER) throw new MeetingError("meetingWrongState", "The meeting was imported as a text transcript. It has no audio to transcribe again.");
    if (record.status === "planned" || record.status === "recording" || record.status === "paused" || record.awaitingCapture) {
      throw new MeetingError("meetingWrongState", "The meeting has no finished recording to transcribe again.");
    }
    if (this.store.audioFor(record.id).length === 0) throw new MeetingError("meetingWrongState", "The meeting's audio was deleted, so it cannot be transcribed again.");
    // A transcript or summary of the older run that arrives later is dropped: the generation says which run the Host waits for.
    this.abortSummary(record.id);
    this.replaceOpenRun(record.id, "Replaced by a newer transcription.");
    this.patch(record, { generation: record.generation + 1, transcriber, failure: null, waitReason: null, waitResumeAt: null });
    this.requestTranscription(this.store.getMeeting(record.id)!, transcriber);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  private useTranscript(record: MeetingRecord, runId: string): MeetingDetail {
    const run = this.store.getRun(runId);
    if (!run || run.meetingId !== record.id) throw new MeetingError("meetingNotFound", `Transcript run not found: ${runId}`);
    if (run.state !== "done") throw new MeetingError("meetingWrongState", "Only a finished transcript can be the one the meeting shows.");
    this.patch(record, { visibleRunId: runId });
    // A newer transcription still in flight is given up for the chosen one: the meeting would wait for it forever once the worker stops it,
    // so the notes are written from the chosen transcript instead.
    if (this.replaceOpenRun(record.id, "Replaced by a chosen transcript.")) {
      this.abortSummary(record.id);
      this.startSummary(this.store.getMeeting(record.id)!);
    }
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** Fails the meeting's queued or running run and tells the worker to stop it. Returns whether there was one. */
  private replaceOpenRun(meetingId: string, reason: string): boolean {
    const open = this.store.openRun(meetingId);
    if (!open) return false;
    this.store.updateRun(open.id, { state: "failed", finishedAt: this.now(), error: reason });
    this.worker?.sendWorkerEvent({ type: "meetingTranscriptionCancelled", meetingId, runId: open.id });
    return true;
  }

  // MARK: Summary

  private summarizeAgain(record: MeetingRecord): MeetingDetail {
    if (record.status === "summarizing") return this.detail(record);
    if (record.status !== "ready" && record.status !== "failed") throw new MeetingError("meetingWrongState", `The meeting is ${record.status}; it can be summarized once its transcript is ready.`);
    if (record.visibleRunId === undefined) throw new MeetingError("meetingWrongState", "The meeting has no transcript to summarize yet.");
    this.startSummary(record);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** Puts off writing the notes again until the namings stop (`VOICE_NAME_SUMMARY_DELAY_MS`); each naming starts the wait over. */
  private scheduleSummary(meetingId: string): void {
    this.scheduledSummaries.set(meetingId, this.now() + this.voiceNameSummaryDelayMs);
    this.scheduleCheck();
  }

  /** `summarizeMeeting` with `scheduledOnly`: the summary a naming scheduled runs now; with none scheduled, nothing runs. */
  private runScheduledSummary(record: MeetingRecord): MeetingDetail {
    if (!this.scheduledSummaries.delete(record.id)) return this.detail(record);
    if (canSummarizeAgain(record)) this.startSummary(record);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** Marks the meeting `summarizing` and asks the summarizer outside the line of changes; its answer comes back through it. */
  private startSummary(record: MeetingRecord): void {
    const runId = record.visibleRunId;
    if (runId === undefined) {
      this.patch(record, { status: "failed", failure: "The meeting has no transcript to summarize." });
      return;
    }
    const event = this.store.getEvent(record.id);
    const everyone = meetingAttendees(record.attendees, event);
    const user = everyone.find((attendee) => attendee.self === true);
    const voiceNames = this.store.getRun(runId)?.voiceNames ?? [];
    const request = {
      meetingId: record.id,
      title: event?.title ?? record.title,
      attendees: otherAttendees(everyone).map((attendee) => attendee.name),
      ...(user ? { user: user.email && user.email !== user.name ? `${user.name} <${user.email}>` : user.name } : {}),
      ...(voiceNames.length > 0 ? { voiceNames } : {}),
      transcript: transcriptText(readableSegments(this.store.segments(runId))),
      keptActions: this.store.actionsFor(record.id).filter((action) => action.status !== "open").map((action) => action.title),
      ...(record.memo ? { memo: record.memo } : {}),
      ...(record.context ? { context: record.context } : {}),
    };
    this.abortSummary(record.id);
    const pending: PendingSummary = { token: (this.summaryCounter += 1), controller: new AbortController() };
    this.summaries.set(record.id, pending);
    this.patch(record, { status: "summarizing", failure: null, waitReason: null, waitResumeAt: null });
    const generation = record.generation;
    void this.options.summarizer.summarize(request, pending.controller.signal).then(
      (result) => this.serialize(() => this.summaryDone(record.id, generation, pending.token, runId, result)),
      (error: unknown) => this.serialize(async () => this.summaryFailed(record.id, generation, pending.token, error instanceof Error ? error.message : String(error))),
    ).catch((error: unknown) => this.log("meeting summary could not be applied", { meetingId: record.id, error: error instanceof Error ? error.message : String(error) }));
  }

  /** Stops waiting for the summary under way and drops the scheduled one: whoever calls this writes the notes again or removes the meeting. */
  private abortSummary(meetingId: string): void {
    this.summaries.get(meetingId)?.controller.abort();
    this.summaries.delete(meetingId);
    this.scheduledSummaries.delete(meetingId);
  }

  /** The meeting a summary answer is for, when it still is the one asked for: not deleted, not transcribed again, not asked a second time. */
  private currentSummary(meetingId: string, generation: number, token: number): MeetingRecord | undefined {
    const record = this.store.getMeeting(meetingId);
    if (!record || record.generation !== generation || record.status !== "summarizing" || this.summaries.get(meetingId)?.token !== token) {
      this.log("meeting summary dropped", { meetingId, reason: record ? "superseded" : "meeting deleted" });
      return undefined;
    }
    return record;
  }

  private async summaryDone(meetingId: string, generation: number, token: number, runId: string, result: MeetingSummaryResult): Promise<void> {
    const record = this.currentSummary(meetingId, generation, token);
    if (!record) return;
    this.summaries.delete(meetingId);
    const now = this.now();
    try {
      this.store.transaction(() => {
        this.mergeActions(record, result);
        const event = this.store.getEvent(meetingId);
        const title = result.suggestedTitle?.replace(/\s+/g, " ").trim();
        this.store.saveNotes({ meetingId, summary: result.summary, decisions: result.decisions, runId, createdAt: now });
        this.store.updateMeeting(meetingId, {
          status: "ready", failure: null, updatedAt: now, liveCandidates: [], notesUnread: true,
          ...(title && !record.titleSet && !event ? { title: title.slice(0, 300) } : {}),
        });
      });
    } catch (error) {
      this.log("meeting notes could not be saved", { meetingId, error: error instanceof Error ? error.message : String(error) });
      this.patch(record, { status: "failed", failure: "The notes could not be saved." });
      return;
    }
    this.dirty = true;
    this.planner.forgetLive(meetingId);
  }

  private summaryFailed(meetingId: string, generation: number, token: number, message: string): void {
    const record = this.currentSummary(meetingId, generation, token);
    if (!record) return;
    this.summaries.delete(meetingId);
    this.patch(record, { status: "failed", failure: message });
  }

  /**
   * Only `open` actions are replaced: a handed-off or finished one keeps its number and its Pickle, and a new action that repeats one
   * of them by title is not added again. Numbers come from the meeting's counter, so a replaced action's number is never reused.
   */
  private mergeActions(record: MeetingRecord, result: MeetingSummaryResult): void {
    const kept = this.store.actionsFor(record.id).filter((action) => action.status !== "open");
    const seen = new Set(kept.map((action) => normalizeTitle(action.title)));
    this.store.deleteOpenActions(record.id);
    let next = record.nextActionNumber;
    const now = this.now();
    for (const action of result.actions) {
      const key = normalizeTitle(action.title);
      if (seen.has(key)) continue;
      seen.add(key);
      this.store.saveAction({
        meetingId: record.id, number: next, title: action.title, kind: action.kind, status: "open", updatedAt: now,
        ...(action.evidenceMs !== undefined ? { evidenceMs: action.evidenceMs } : {}),
        ...(action.quote !== undefined ? { quote: action.quote } : {}),
      });
      next += 1;
    }
    this.store.updateMeeting(record.id, { nextActionNumber: next });
  }

  // MARK: Import

  /**
   * The file is checked, hashed, and copied outside the line of changes (it can be gigabytes, and every other meeting command and the CLI's
   * 60 s wait would queue behind it); only the commit runs inside it. Imports of the same content are made one after the other by hash, so two
   * that race never make two meetings: the second finds the first's meeting and answers `duplicate`.
   */
  private async importFile(command: Extract<MeetingCommand, { type: "importMeeting" }>, context: MeetingCommandContext): Promise<MeetingCommandResult> {
    if (!path.isAbsolute(command.path)) throw new MeetingError("meetingImportInvalid", `The file path must be absolute: ${command.path}`);
    const extension = path.extname(command.path).slice(1).toLowerCase();
    const isText = TEXT_IMPORT_EXTENSIONS.has(extension);
    // A text transcript is a file on the Mac that the phone (or a turn it began) chose without seeing it; audio import is unchanged.
    if (isText && context.remote) throw new MeetingError("meetingRemoteRefused", "A request from the phone cannot import a text transcript from the Mac. Import it on the Mac.");
    if (!isText && !IMPORT_EXTENSIONS.has(extension)) throw new MeetingError("meetingImportInvalid", `This file type is not supported: ${extension === "" ? "no extension" : `.${extension}`}.`);
    let info;
    try {
      info = await stat(command.path);
    } catch {
      throw new MeetingError("meetingImportInvalid", `The file was not found: ${command.path}`);
    }
    if (!info.isFile()) throw new MeetingError("meetingImportInvalid", `This is not a file: ${command.path}`);
    if (isText && info.size > MAX_TEXT_TRANSCRIPT_BYTES) throw new MeetingError("meetingImportInvalid", `A text transcript can be at most ${MAX_TEXT_TRANSCRIPT_BYTES / (1024 * 1024)} MB: ${command.path}`);
    const { sha256 } = await hashFile(command.path);

    for (;;) {
      const pending = this.imports.get(sha256);
      if (pending) {
        await pending.catch(() => undefined);
        continue;
      }
      const existing = await this.serialize(() => {
        const found = this.store.findByHash(sha256);
        return found ? this.detail(found) : undefined;
      });
      if (existing) return { meeting: existing, duplicate: true };
      // Another import of this content may have started while the check waited its turn.
      if (this.imports.has(sha256)) continue;
      const work = isText ? this.copyAndCommitTextImport(command, extension, info, sha256) : this.copyAndCommitImport(command, extension, info, sha256);
      this.imports.set(sha256, work);
      try {
        return await work;
      } finally {
        this.imports.delete(sha256);
      }
    }
  }

  private async copyAndCommitImport(command: Extract<MeetingCommand, { type: "importMeeting" }>, extension: string, info: Stats, sha256: string): Promise<MeetingCommandResult> {
    const id = this.newId();
    const transcriber = command.transcriber ?? this.store.settings().transcriber;
    let committed = false;
    try {
      const folder = await createMeetingFolder(this.options.rootDir, id);
      const copied = await copyOriginal(command.path, folder, extension);
      const startedAt = command.at !== undefined ? Date.parse(command.at) : info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
      const title = command.title ?? command.event?.title ?? titleFromFileName(command.path);
      return await this.serialize(async () => {
        if (command.event) await this.claimEvent(command.event);
        const now = this.now();
        this.store.transaction(() => {
          this.store.insertMeeting({
            id, title, titleSet: command.title !== undefined || command.event !== undefined, source: "imported", status: "transcribing", generation: 1,
            startedAt: Math.round(startedAt), bytes: copied.bytes, contentHash: sha256, interrupted: false, awaitingCapture: false, transcriber,
            nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
          });
          if (command.event) this.store.setEvent(id, command.event);
          this.store.addAudio({ meetingId: id, role: "original", relPath: path.relative(folder.root, copied.path), format: extension, bytes: copied.bytes });
        });
        committed = true;
        this.dirty = true;
        this.requestTranscription(this.store.getMeeting(id)!, transcriber);
        return { meeting: this.detail(this.store.getMeeting(id)!), duplicate: false };
      });
    } catch (error) {
      if (!committed) await removeMeetingFolder(this.options.rootDir, id).catch(() => undefined);
      if (error instanceof MeetingError) throw error;
      this.log("meeting import failed", { error: error instanceof Error ? error.message : String(error) });
      throw new MeetingError("meetingWriteFailed", `The file could not be imported: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * A text transcript has no audio and nothing to transcribe: it is read here, before anything is created (a file with no text leaves no
   * folder), stored as `transcript/original.<ext>`, kept as a finished `file` run, and the meeting goes straight to summarizing.
   */
  private async copyAndCommitTextImport(command: Extract<MeetingCommand, { type: "importMeeting" }>, extension: string, info: Stats, sha256: string): Promise<MeetingCommandResult> {
    let parsed: ParsedTranscript;
    try {
      parsed = parseTranscriptText(decodeTranscriptBytes(await readFile(command.path)), extension);
    } catch (error) {
      throw new MeetingError("meetingImportInvalid", error instanceof TranscriptTextError ? error.message : `The file could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    const id = this.newId();
    let committed = false;
    try {
      const folder = await createMeetingFolder(this.options.rootDir, id, "text");
      const copied = await copyOriginal(command.path, folder, extension);
      const startedAt = command.at !== undefined ? Date.parse(command.at) : info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
      const title = command.title ?? command.event?.title ?? titleFromFileName(command.path);
      return await this.serialize(async () => {
        if (command.event) await this.claimEvent(command.event);
        const now = this.now();
        const runId = `run-${randomUUID().slice(0, 12)}`;
        this.store.transaction(() => {
          this.store.insertMeeting({
            id, title, titleSet: command.title !== undefined || command.event !== undefined, source: "imported", status: "transcribing", generation: 1,
            startedAt: Math.round(startedAt), bytes: copied.bytes, contentHash: sha256, interrupted: false, awaitingCapture: false, transcriber: TEXT_TRANSCRIBER,
            visibleRunId: runId, nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
            ...(parsed.durationMs !== undefined ? { durationMs: parsed.durationMs } : {}),
          });
          if (command.event) this.store.setEvent(id, command.event);
          this.store.insertRun({ id: runId, meetingId: id, transcriber: TEXT_TRANSCRIBER, state: "done", createdAt: now });
          this.store.updateRun(runId, { finishedAt: now });
          this.store.insertSegments(runId, parsed.segments);
        });
        committed = true;
        this.dirty = true;
        this.startSummary(this.store.getMeeting(id)!);
        return { meeting: this.detail(this.store.getMeeting(id)!), duplicate: false };
      });
    } catch (error) {
      if (!committed) await removeMeetingFolder(this.options.rootDir, id).catch(() => undefined);
      if (error instanceof MeetingError) throw error;
      this.log("meeting import failed", { error: error instanceof Error ? error.message : String(error) });
      throw new MeetingError("meetingWriteFailed", `The file could not be imported: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // MARK: Memos

  /** Adds one line to the memo. `atMs` is the elapsed recording time while the meeting records (or is paused), unless the caller names one; after the meeting there is none. */
  private addMemo(record: MeetingRecord, command: Extract<MeetingCommand, { type: "addMeetingMemo" }>): MeetingDetail {
    if (command.text.trim() === "") throw new MeetingError("meetingInvalid", "A memo needs some text.");
    const recording = (record.status === "recording" || record.status === "paused") && record.startedAt !== undefined;
    const atMs = command.atMs ?? (recording ? Math.max(0, this.now() - record.startedAt!) : undefined);
    return this.saveMemo(record, appendMemoLine(record.memo, memoLine(command.text, atMs)));
  }

  /** Replaces the memo. With a `base` (the memo the editor opened) lines added since stay; any other change since is a conflict. */
  private setMemo(record: MeetingRecord, command: Extract<MeetingCommand, { type: "setMeetingMemo" }>): MeetingDetail {
    const merged = command.base === undefined ? { memo: command.text } : mergeMemo(record.memo, command.base, command.text);
    if ("conflict" in merged) throw new MeetingError("meetingMemoChanged", "The memo changed elsewhere while it was being edited. Load it again.");
    return this.saveMemo(record, merged.memo);
  }

  private saveMemo(record: MeetingRecord, text: string): MeetingDetail {
    const memo = meetingMemo(text);
    if (memo !== null && [...memo].length > MEETING_MEMO_MAX_CHARS) throw new MeetingError("meetingInvalid", `A meeting's memo keeps at most ${MEETING_MEMO_MAX_CHARS} characters.`);
    return this.patchedDetail(record, { memo });
  }

  // MARK: Events, planned meetings, edits

  private async linkEvent(record: MeetingRecord, event: MeetingEvent): Promise<MeetingDetail> {
    if (record.status === "planned") throw new MeetingError("meetingWrongState", "A planned meeting is its event. Cancel it instead.");
    await this.claimEvent(event, record.id);
    this.store.setEvent(record.id, event);
    return this.patchedDetail(this.store.getMeeting(record.id)!, { title: event.title, titleSet: true });
  }

  /**
   * Makes room for `event` on `meetingId` (or on a meeting about to be made): one Google event belongs to one meeting. A planned meeting
   * the calendar sync made for it gives way, without being dismissed (the event now has its meeting, so the sync leaves it alone); a
   * recorded or imported meeting keeps it, and the link is refused.
   */
  private async claimEvent(event: MeetingEvent, meetingId?: string): Promise<void> {
    if (event.ref === undefined) return;
    for (;;) {
      const holder = this.store.findByEventRef(event.ref);
      if (!holder || holder.id === meetingId) return;
      if (holder.status !== "planned") {
        throw new MeetingError("meetingWrongState", `The event is already linked to another meeting: ${holder.title} (${holder.id}).`);
      }
      await this.remove(holder, { dismiss: false });
    }
  }

  private unlinkEvent(record: MeetingRecord): MeetingDetail {
    if (record.status === "planned") throw new MeetingError("meetingWrongState", "A planned meeting is its event. Cancel it instead.");
    const event = this.store.getEvent(record.id);
    // The user took this event off the meeting: a calendar sync does not plan it again.
    if (event?.ref) this.store.dismissEvent(event.ref, this.now());
    this.store.setEvent(record.id, undefined);
    return this.patchedDetail(record, {});
  }

  private async plan(event: MeetingEvent): Promise<MeetingDetail> {
    const planned = event.ref !== undefined ? this.store.findByEventRef(event.ref) : undefined;
    if (planned) {
      if (planned.status === "planned") return this.detail(planned);
      throw new MeetingError("meetingWrongState", `The event is already linked to a meeting: ${planned.title} (${planned.id}).`);
    }
    const now = this.now();
    const id = this.newId();
    this.store.transaction(() => {
      this.store.insertMeeting({
        id, title: event.title, titleSet: true, source: "planned", status: "planned", generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
        nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
      });
      this.store.setEvent(id, event);
    });
    this.dirty = true;
    return this.detail(this.store.getMeeting(id)!);
  }

  private edit(record: MeetingRecord, command: Extract<MeetingCommand, { type: "editMeeting" }>): MeetingDetail {
    const patch: MeetingPatch = {};
    if (command.title !== undefined) {
      Object.assign(patch, { title: command.title, titleSet: true });
      // A calendar sync must not put the event's title back over the one the user chose for a planned meeting.
      if (this.store.getEvent(record.id)?.origin === "google") this.store.markEventEdited(record.id);
    }
    // The meeting's own list: the calendar changing the event's later does not touch it.
    if (command.attendees !== undefined) patch.attendees = command.attendees satisfies MeetingAttendee[];
    if (command.startedAt !== undefined) Object.assign(patch, movedMeetingStart(record, Date.parse(command.startedAt)));
    this.patch(record, patch);
    return this.detail(this.store.getMeeting(record.id)!);
  }


  // MARK: Actions

  private addAction(record: MeetingRecord, command: Extract<MeetingCommand, { type: "addMeetingAction" }>): MeetingAction[] {
    const number = record.nextActionNumber;
    this.store.transaction(() => {
      this.store.saveAction({
        meetingId: record.id, number, title: command.title, kind: command.kind ?? "mine", status: "open", updatedAt: this.now(),
        ...(command.evidenceMs !== undefined ? { evidenceMs: command.evidenceMs } : {}),
      });
      this.store.updateMeeting(record.id, { nextActionNumber: number + 1 });
    });
    this.patch(record, {});
    return this.actions(record.id);
  }

  private editAction(record: MeetingRecord, command: Extract<MeetingCommand, { type: "editMeetingAction" }>): MeetingAction[] {
    const action = this.requireAction(record.id, command.number);
    if (action.status !== "open") throw new MeetingError("meetingActionBusy", `Action ${action.number} is ${action.status}; only an open action can be edited.`);
    this.store.saveAction({ ...action, title: command.title ?? action.title, kind: command.kind ?? action.kind, updatedAt: this.now() });
    this.patch(record, {});
    return this.actions(record.id);
  }

  private setActionDone(record: MeetingRecord, number: number, done: boolean): MeetingAction[] {
    const action = this.requireAction(record.id, number);
    if (action.status === "handing") throw new MeetingError("meetingActionBusy", `Action ${action.number} is being handed off.`);
    if (done && action.status !== "done") {
      this.store.saveAction({ ...action, status: "done", updatedAt: this.now() });
    } else if (!done && action.status === "done") {
      const { pickleSessionId: _pickle, reason: _reason, ...rest } = action;
      this.store.saveAction({ ...rest, status: "open", updatedAt: this.now() });
    }
    this.patch(record, {});
    return this.actions(record.id);
  }

  private requireAction(meetingId: string, number: number): MeetingActionRecord {
    const action = this.store.getAction(meetingId, number);
    if (!action) throw new MeetingError("meetingNotFound", `Action ${number} was not found in this meeting.`);
    return action;
  }

  // MARK: Handoff

  /**
   * Claims the actions at once (`handing`), so a second click or a CLI call at the same moment finds them taken, then makes the
   * Pickles outside the line of changes, writing each one's actions down as its Pickle appears. A Pickle that cannot be made sends its
   * actions back to `open` with the reason; a Host that stops midway sends the unfinished ones back at its next start.
   */
  private async handOff(command: Extract<MeetingCommand, { type: "handOffMeetingActions" }>): Promise<MeetingCommandResult> {
    const claim = await this.serialize(() => this.claimActions(command));
    const cwd = command.cwd ?? this.options.pickles.defaultCwd();
    const groups = command.mode === "each" ? claim.actions.map((action) => [action]) : [claim.actions];

    // The Pickles are made one after the other, outside the line of changes: each takes seconds and other commands must not wait for them.
    // Each group is written down inside the line as soon as its Pickle exists, so a completion or deletion that arrives while the later
    // Pickles are still being made already finds its actions `running` with their session.
    const outcomes: Array<{ numbers: number[]; sessionId?: string; error?: string }> = [];
    for (const group of groups) {
      const numbers = group.map((action) => action.number);
      let outcome: { numbers: number[]; sessionId?: string; error?: string };
      try {
        const created = await this.options.pickles.create({
          title: handoffTitle(claim.title, group),
          instructions: handoffInstructions({ id: claim.meetingId, title: claim.title, ...(claim.notes ? { summary: claim.notes.summary, decisions: claim.notes.decisions } : {}) }, group),
          cwd,
        });
        outcome = { numbers, sessionId: created.sessionId };
      } catch (error) {
        outcome = { numbers, error: error instanceof Error ? error.message : String(error) };
      }
      outcomes.push(outcome);
      await this.serialize(() => this.commitHandoffGroup(claim.meetingId, outcome));
    }
    const started = outcomes.filter((outcome): outcome is { numbers: number[]; sessionId: string } => outcome.sessionId !== undefined);
    if (started.length === 0) {
      throw new MeetingError("meetingWriteFailed", `The Pickle could not be created: ${outcomes[0]?.error ?? "unknown error"}`);
    }
    return this.serialize(() => {
      const current = this.store.getMeeting(claim.meetingId);
      return {
        pickles: started.map((outcome) => ({ numbers: outcome.numbers, sessionId: outcome.sessionId })),
        ...(current ? { meeting: this.detail(current), actions: this.actions(claim.meetingId) } : {}),
      };
    });
  }

  /** One group's actions leave `handing`: `running` with the Pickle's session, or `open` again with the reason it could not be made. */
  private commitHandoffGroup(meetingId: string, outcome: { numbers: number[]; sessionId?: string; error?: string }): void {
    const at = this.now();
    this.store.transaction(() => {
      for (const number of outcome.numbers) {
        const action = this.store.getAction(meetingId, number);
        if (!action || action.status !== "handing") continue;
        const { pickleSessionId: _pickle, reason: _reason, ...rest } = action;
        this.store.saveAction(outcome.sessionId !== undefined
          ? { ...rest, status: "running", pickleSessionId: outcome.sessionId, updatedAt: at }
          : { ...rest, status: "open", reason: (outcome.error ?? "The Pickle could not be created.").slice(0, 500), updatedAt: at });
      }
    });
    const current = this.store.getMeeting(meetingId);
    if (current) this.patch(current, {});
  }

  /** Takes the actions: all must be `open`, and they become `handing` together or not at all. */
  private async claimActions(command: Extract<MeetingCommand, { type: "handOffMeetingActions" }>): Promise<{ meetingId: string; title: string; notes: { summary: string; decisions: string[] } | undefined; actions: HandoffAction[] }> {
    const record = this.resolve(command.meetingId);
    const numbers = [...new Set(command.numbers)].sort((a, b) => a - b);
    const actions = numbers.map((number) => this.requireAction(record.id, number));
    const taken = actions.find((action) => action.status !== "open");
    if (taken) throw new MeetingError("meetingActionBusy", `Action ${taken.number} is ${taken.status}, not open. Nothing was handed off.`);
    const now = this.now();
    this.store.transaction(() => {
      for (const action of actions) this.store.saveAction({ ...action, status: "handing", updatedAt: now });
    });
    this.patch(record, {});
    const notes = this.store.getNotes(record.id);
    return {
      meetingId: record.id,
      title: this.store.getEvent(record.id)?.title ?? record.title,
      notes: notes ? { summary: notes.summary, decisions: notes.decisions } : undefined,
      actions: actions.map((action) => this.handoffAction(record, action)),
    };
  }

  private handoffAction(record: MeetingRecord, action: MeetingActionRecord): HandoffAction {
    let nearby: string | undefined;
    if (action.evidenceMs !== undefined && record.visibleRunId !== undefined) {
      const segments = this.store.segments(record.visibleRunId, { fromMs: Math.max(0, action.evidenceMs - HANDOFF_CONTEXT_WINDOW_MS), toMs: action.evidenceMs + HANDOFF_CONTEXT_WINDOW_MS });
      const text = transcriptText(readableSegments(segments));
      nearby = text.length > HANDOFF_CONTEXT_MAX_CHARS ? `${text.slice(0, HANDOFF_CONTEXT_MAX_CHARS)}…` : text;
    }
    return {
      number: action.number, title: action.title, kind: action.kind,
      ...(action.evidenceMs !== undefined ? { evidenceMs: action.evidenceMs } : {}),
      ...(action.quote !== undefined ? { quote: action.quote } : {}),
      ...(nearby ? { nearby } : {}),
    };
  }

  /** A Pickle finished: the actions it was running are done. Called by the Host's completion routing, before the completion goes anywhere else. */
  pickleCompleted(sessionId: string): Promise<void> {
    return this.serialize(async () => {
      // The turn is over, so it no longer came from the phone.
      this.remoteTurns.forget(sessionId);
      const running = this.store.runningActionsOfPickle(sessionId);
      if (running.length === 0) return;
      const now = this.now();
      this.store.transaction(() => {
        for (const action of running) this.store.saveAction({ ...action, status: "done", updatedAt: now });
      });
      this.dirty = true;
    });
  }

  /** A Pickle was deleted: the actions it was running go back to `open`, with the reason, so they can be handed off again. */
  sessionDeleted(sessionId: string): Promise<void> {
    return this.serialize(async () => {
      this.remoteTurns.forget(sessionId);
      const running = this.store.runningActionsOfPickle(sessionId);
      if (running.length === 0) return;
      const now = this.now();
      this.store.transaction(() => {
        for (const action of running) {
          const { pickleSessionId: _pickle, ...rest } = action;
          this.store.saveAction({ ...rest, status: "open", reason: "The Pickle was deleted.", updatedAt: now });
        }
      });
      this.dirty = true;
    });
  }

  // MARK: Deleting

  private async remove(record: MeetingRecord, removal: { dismiss: boolean } = { dismiss: true }): Promise<void> {
    this.abortSummary(record.id);
    this.planner.forget(record.id);
    // A briefing that has not arrived is taken back with its meeting; a Google event the user removed is not planned again by the next sync.
    await this.planner.withdrawBriefing(record);
    const event = this.store.getEvent(record.id);
    if (removal.dismiss && event?.ref) this.store.dismissEvent(event.ref, this.now());
    // No run id: the worker drops every transcription of this meeting, whatever its run. Its late answer would be dropped here anyway.
    if (this.store.openRun(record.id)) this.worker?.sendWorkerEvent({ type: "meetingTranscriptionCancelled", meetingId: record.id });
    this.store.deleteMeeting(record.id);
    this.dirty = true;
    // The row is gone first: every later report for it is dropped, and a failed folder removal leaves only files nobody reads.
    await removeMeetingFolder(this.options.rootDir, record.id).catch((error: unknown) => {
      this.log("meeting folder could not be removed", { meetingId: record.id, error: error instanceof Error ? error.message : String(error) });
    });
    this.log("meeting deleted", { meetingId: record.id });
  }

  private async deleteAudio(record: MeetingRecord): Promise<MeetingDetail> {
    if (record.transcriber === TEXT_TRANSCRIBER) throw new MeetingError("meetingWrongState", "The meeting was imported as a text transcript. It has no audio to delete.");
    if (record.status === "recording" || record.status === "paused" || record.status === "transcribing" || record.status === "waitingApp") {
      throw new MeetingError("meetingWrongState", `The meeting is ${record.status}; its audio is still needed.`);
    }
    const folder = this.folderOf(record.id);
    await rm(folder.audio, { recursive: true, force: true });
    await rm(folder.recording, { recursive: true, force: true });
    this.store.clearAudio(record.id);
    // The same file may be imported again once its copy is gone.
    return this.patchedDetail(record, { bytes: 0, contentHash: null });
  }

  // MARK: Helpers

  private newId(): string {
    for (;;) {
      const id = this.idFactory();
      if (!this.store.getMeeting(id)) return id;
    }
  }

  /** The user opened the notes in the app. `updatedAt` stays: reading them is not a change to the meeting. */
  private markNotesRead(record: MeetingRecord): MeetingDetail {
    if (record.notesUnread) {
      this.store.updateMeeting(record.id, { notesUnread: false });
      this.dirty = true;
    }
    return this.detail(this.store.getMeeting(record.id)!);
  }

  /** Writes the changed fields and marks the meetings changed; `updatedAt` follows. */
  private patchedDetail(record: MeetingRecord, patch: Parameters<MeetingStore["updateMeeting"]>[1]): MeetingDetail {
    this.patch(record, patch);
    return this.detail(this.store.getMeeting(record.id)!);
  }

  private patch(record: MeetingRecord, patch: Parameters<MeetingStore["updateMeeting"]>[1]): void {
    this.store.updateMeeting(record.id, { updatedAt: this.now(), ...patch });
    this.dirty = true;
  }

  private publishIfChanged(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.store.bumpRevision();
    if (this.clients.size === 0) return;
    const snapshot = this.snapshot();
    for (const client of [...this.clients]) client.sendMeetingsSnapshot(snapshot);
  }

  private serialize<T>(work: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(async () => {
      try {
        return await work();
      } finally {
        this.publishIfChanged();
      }
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }
}
