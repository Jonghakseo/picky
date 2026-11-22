import type { CalendarEvent, MeetingAttendee, MeetingBriefer, MeetingBriefingRequest, MeetingCalendar, MeetingCandidateFinder, MeetingEvent, MeetingSettings } from "../domain/meeting.js";
import { briefingHasUserMaterial, describeOwnedAction, meetingAttendees, meetingLocation, otherAttendees } from "../domain/meeting.js";
import { promptMaterials, type MeetingBriefingSource, type MeetingPromptMaterial } from "../domain/meeting-material.js";
import type { LogField } from "../local-log.js";
import type { InboxItem, InboxSource } from "./inbox-protocol.js";
import type { InboxPostRequest, InboxPostResult } from "./inbox-service.js";
import { InboxError } from "./inbox-service.js";
import { MeetingError } from "./meeting-error.js";
import {
  AUTO_RECORD_OPEN_MS,
  BRIEFING_HEAD_START_MS,
  BRIEFING_PAST_MEETINGS,
  BRIEFING_RESEARCH_HEAD_START_MS,
  BRIEFING_REWRITE_QUIET_MS,
  BRIEFING_WINDOW_MS,
  briefingMailTitle,
  CALENDAR_SYNC_INTERVAL_MS,
  CALENDAR_SYNC_WINDOW_MS,
  candidateKey,
  defaultMeetingTitle,
  isDeclinedEvent,
  isPlannableEvent,
  LIVE_CANDIDATES_CAP,
  liveLinesText,
  sharesAttendee,
  similarTitle,
} from "./meeting-policy.js";
import { flagUnclearSegments } from "./meeting-transcript-quality.js";
import type { LiveCandidate, MeetingEventRecord, MeetingPatch, MeetingRecord, MeetingStore } from "./meeting-store.js";

/** The mailbox as meetings use it: the briefing is posted, and a briefing that has not arrived can be moved or taken back. */
export interface MeetingMailbox {
  post(request: InboxPostRequest): Promise<InboxPostResult>;
  get(id: string): Promise<InboxItem>;
  reschedule(id: string, target: { deliverAt?: number; now?: boolean }): Promise<InboxItem>;
  remove(id: string): Promise<void>;
}

/**
 * The calendar's events in a range as the Hub calendar shows them: every event, meeting or not (a title or a guest list does not say which
 * is a meeting), without cancelled or declined ones. `notConnected`: no Google calendar is connected, so there is nothing to show.
 */
export interface CalendarListing {
  state: "listed" | "notConnected";
  events: CalendarEvent[];
}

/** The longest range one listing reads: a month view spans six weeks. */
export const CALENDAR_LISTING_MAX_MS = 62 * 24 * 60 * 60_000;
/** A listing is read again after this long; the Hub asks every 30 seconds while it shows the calendar. */
const CALENDAR_LISTING_FRESH_MS = 60_000;
const CALENDAR_LISTING_CACHE = 8;

/** What a sync did, as the command answers it. `unavailable`: the calendar could not be read this time. */
export interface CalendarSyncResult {
  state: "synced" | "off" | "notConnected" | "unavailable";
  created: number;
  updated: number;
  cancelled: number;
}

/** The meeting service's side of the planner: its line of changes and the few writes the planner may not make itself. */
export interface MeetingPlannerPort {
  /** Runs work inside the service's one line of changes; whatever it changes is published after it. */
  line<T>(work: () => Promise<T> | T): Promise<T>;
  patch(record: MeetingRecord, patch: MeetingPatch): void;
  /** Something the snapshot shows changed outside `patch`. */
  changed(): void;
  newId(): string;
  /** Deletes a planned meeting; `dismiss: false` for a calendar's own cancellation, so the event may be planned again if it comes back. */
  removeMeeting(record: MeetingRecord, options: { dismiss: boolean }): Promise<void>;
  hasWorker(): boolean;
  startRecording(record: MeetingRecord, switchRecording: boolean): Promise<void>;
}

export interface MeetingPlannerOptions {
  store: MeetingStore;
  mailbox: MeetingMailbox;
  port: MeetingPlannerPort;
  calendar?: MeetingCalendar | undefined;
  briefer?: MeetingBriefer | undefined;
  candidateFinder?: MeetingCandidateFinder | undefined;
  /** Documents a briefing's Task opened by itself, to keep as the meeting's materials. Called inside the line of changes. */
  foundSources?: ((record: MeetingRecord, sources: readonly MeetingBriefingSource[]) => void) | undefined;
  now: () => number;
  /** Longest wait between clock checks (wall clock each time, so a sleeping Mac does not delay them). */
  checkIntervalMs: number;
  syncIntervalMs?: number | undefined;
  log?: ((event: string, fields?: Record<string, LogField>) => void) | undefined;
}

interface BriefingOptions {
  automatic: boolean;
  deliverAt?: number | undefined;
  note?: string | undefined;
}

interface LiveLine {
  atMs: number;
  speaker?: "me" | "them" | undefined;
  text: string;
}

interface LiveState {
  /** The capture generation these lines belong to: a new generation starts a new state and never inherits an old one's lines. */
  generation: number;
  pending: LiveLine[];
  running: boolean;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const isInboxNotFound = (error: unknown): boolean => error instanceof InboxError && error.code === "inboxNotFound";
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const DISMISS_KEEP_MS = 3 * 24 * 60 * 60_000;

/**
 * What the Host does for meetings before and during them (docs/meeting-mode-plan.md 4.1, 4.2, 4.7): it reads the calendar into planned
 * meetings, writes a briefing for each one with attendees, starts recording the ones set to record on their own, and finds promises in
 * the live transcript. The meeting service owns the writes; the planner works inside its line of changes and does its slow calls (the
 * calendar, the briefing writer, the candidate finder) outside it, so a slow primary never holds the other commands.
 */
export class MeetingPlanner {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private nextSyncAt = 0;
  private maintaining = false;
  private syncing: Promise<CalendarSyncResult> | undefined;
  private readonly listings = new Map<string, { at: number; value: Promise<CalendarListing> }>();
  /** Briefings being written now, and since when: the meeting's summary shows it (`briefingWriting`). */
  private readonly briefings = new Map<string, { controller: AbortController; since: number }>();
  /**
   * The last briefing run that failed, by meeting, until the next one starts or the meeting is no longer planned: the summary shows it
   * (`briefingFailure`), so a briefing nobody waited for does not fail without a trace. Kept in memory only, like the run itself.
   */
  private readonly briefingFailures = new Map<string, { at: number; reason: string }>();
  private readonly briefingRetryAt = new Map<string, number>();
  /** Meetings a briefing check has taken and not finished: an overlapping check leaves them alone. */
  private readonly briefingClaims = new Set<string>();
  /** Meetings whose memo or context changed after their briefing was written (or while it was), and when. The entry itself marks one change. */
  private readonly briefingStale = new Map<string, { at: number }>();
  /** Planned meetings whose automatic recording was left to the user because another meeting, started by hand, was recording. */
  private readonly autoRecordLeft = new Set<string>();
  private readonly live = new Map<string, LiveState>();
  private readonly finders = new Map<string, AbortController>();
  private readonly syncIntervalMs: number;

  constructor(private readonly options: MeetingPlannerOptions) {
    this.syncIntervalMs = options.syncIntervalMs ?? CALENDAR_SYNC_INTERVAL_MS;
  }

  private get store(): MeetingStore {
    return this.options.store;
  }

  private get port(): MeetingPlannerPort {
    return this.options.port;
  }

  private now(): number {
    return this.options.now();
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }

  // MARK: Clock

  start(): void {
    this.stopped = false;
    this.nextSyncAt = this.now();
    this.scheduleTick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const controller of [...[...this.briefings.values()].map((run) => run.controller), ...this.finders.values()]) controller.abort();
    this.briefings.clear();
    this.briefingFailures.clear();
    this.briefingStale.clear();
    this.finders.clear();
    this.live.clear();
  }

  private scheduleTick(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().finally(() => this.scheduleTick());
    }, this.options.checkIntervalMs);
    this.timer.unref?.();
  }

  /** One clock check: recordings that came due first (they must not wait for the primary), then the calendar and briefings in the background. */
  private async tick(): Promise<void> {
    try {
      await this.recordDue();
    } catch (error) {
      this.log("meeting auto-record check failed", { error: errorText(error) });
    }
    if (this.maintaining || this.stopped) return;
    this.maintaining = true;
    void this.maintain().finally(() => { this.maintaining = false; });
  }

  private async maintain(): Promise<void> {
    if (this.options.calendar && this.now() >= this.nextSyncAt) {
      await this.syncCalendar(false).catch((error: unknown) => this.log("meeting calendar sync failed", { error: errorText(error) }));
    }
    // Not awaited: a briefing gathered by a Task takes minutes, and the next calendar read must not wait for it. A meeting being
    // written is claimed, so the next check passes over it.
    void this.writeDueBriefings().catch((error: unknown) => this.log("meeting briefing check failed", { error: errorText(error) }));
  }

  /** Reads the calendar at the next clock check, for a setting that was just turned on. */
  syncSoon(): void {
    this.nextSyncAt = this.now();
  }

  // MARK: Calendar listing

  /**
   * `listCalendarEvents`: the calendar's events between two times, read from the primary outside the line of changes. Nothing is stored;
   * the same range is answered from memory for a minute. Rejects when the calendar could not be read.
   */
  async listEvents(range: { from: string; to: string }): Promise<CalendarListing> {
    const from = Date.parse(range.from);
    const to = Date.parse(range.to);
    if (!(to > from)) throw new MeetingError("meetingInvalid", "The range must end after it starts.");
    if (to - from > CALENDAR_LISTING_MAX_MS) throw new MeetingError("meetingInvalid", "The range can span at most 62 days.");
    const calendar = this.options.calendar;
    if (!calendar) return { state: "notConnected", events: [] };
    const key = `${iso(from)}/${iso(to)}`;
    const now = this.now();
    const cached = this.listings.get(key);
    if (cached && now - cached.at < CALENDAR_LISTING_FRESH_MS) return cached.value;
    const entry: { at: number; value?: Promise<CalendarListing> } = { at: now };
    const value = calendar.listEvents({ from: iso(from), to: iso(to) }).then(
      (listed): CalendarListing => listed.connected
        ? { state: "listed", events: listed.events.filter((event) => event.status !== "cancelled" && !isDeclinedEvent(event)) }
        : { state: "notConnected", events: [] },
      (error: unknown) => {
        // Only this read's own entry goes: a newer read of the range may have replaced it (tools/meeting-spike/tla/CalendarListing.tla).
        if (this.listings.get(key) === entry) this.listings.delete(key);
        throw new MeetingError("meetingWriteFailed", `The calendar could not be read: ${errorText(error)}`);
      },
    );
    entry.value = value;
    this.listings.delete(key);
    this.listings.set(key, entry as { at: number; value: Promise<CalendarListing> });
    while (this.listings.size > CALENDAR_LISTING_CACHE) this.listings.delete(this.listings.keys().next().value as string);
    return value;
  }

  // MARK: Calendar sync

  /** `syncMeetingCalendar`: reads the calendar now, then writes the briefings that came due. Rejects when the calendar could not be read. */
  async syncNow(): Promise<CalendarSyncResult> {
    const result = await this.syncCalendar(true);
    await this.writeDueBriefings().catch((error: unknown) => this.log("meeting briefing check failed", { error: errorText(error) }));
    return result;
  }

  private syncCalendar(explicit: boolean): Promise<CalendarSyncResult> {
    if (this.syncing) return this.syncing;
    const run = this.runSync(explicit).finally(() => { this.syncing = undefined; });
    this.syncing = run;
    return run;
  }

  private async runSync(explicit: boolean): Promise<CalendarSyncResult> {
    const none = (state: CalendarSyncResult["state"]): CalendarSyncResult => ({ state, created: 0, updated: 0, cancelled: 0 });
    const calendar = this.options.calendar;
    if (!calendar) return none("notConnected");
    // What the sync saw before it read: a meeting is changed only if its event row still has this version afterwards.
    const read = await this.port.line(() => {
      if (!this.store.settings().calendarSync) return undefined;
      const now = this.now();
      const planned = new Map<string, { ref: string; version: number }>();
      for (const record of this.store.meetingsWithStatus("planned")) {
        const event = this.store.getEvent(record.id);
        if (event?.origin === "google" && event.ref !== undefined) planned.set(record.id, { ref: event.ref, version: event.version });
      }
      return { now, planned };
    });
    if (!read) return none("off");
    this.nextSyncAt = read.now + this.syncIntervalMs;
    let listed: Awaited<ReturnType<MeetingCalendar["listEvents"]>>;
    try {
      listed = await calendar.listEvents({ from: iso(read.now), to: iso(read.now + CALENDAR_SYNC_WINDOW_MS) });
    } catch (error) {
      if (explicit) throw new MeetingError("meetingWriteFailed", `The calendar could not be read: ${errorText(error)}`);
      this.log("meeting calendar could not be read", { error: errorText(error) });
      return none("unavailable");
    }
    if (!listed.connected) return none("notConnected");
    return this.port.line(async () => {
      const result = none("synced");
      // The Host stopped while the calendar answered: nothing is written.
      if (this.stopped) return none("unavailable");
      for (const event of listed.events) {
        if (this.stopped) return result;
        await this.applyEvent(event, read.planned, result);
      }
      if (this.stopped) return result;
      await this.cancelVanished(listed.events, read, result);
      this.store.pruneDismissedEvents(this.now() - DISMISS_KEEP_MS);
      if (result.created + result.updated + result.cancelled > 0) this.log("meeting calendar synced", { created: result.created, updated: result.updated, cancelled: result.cancelled });
      return result;
    });
  }

  private async applyEvent(event: CalendarEvent, seen: ReadonlyMap<string, { ref: string; version: number }>, result: CalendarSyncResult): Promise<void> {
    const found = this.store.findByEventRef(event.ref);
    if (!found) {
      if (this.planNew(event)) result.created += 1;
      return;
    }
    // A meeting the user already recorded (or imported into) keeps its record, whatever the calendar says now.
    if (found.status !== "planned") return;
    // A declined event is as good as cancelled for the user; `dismiss: false` so it is planned again if they accept it later.
    if (event.status === "cancelled" || isDeclinedEvent(event)) {
      await this.port.removeMeeting(found, { dismiss: false });
      result.cancelled += 1;
      return;
    }
    if (await this.updatePlanned(found, event, seen.get(found.id)?.version)) result.updated += 1;
  }

  /**
   * Plans a meeting for an event that has none, if it is a real meeting that has not ended, the user did not dismiss it, and it is not an
   * occurrence of a recurring event the user took out of meeting mode.
   */
  private planNew(event: CalendarEvent): boolean {
    const now = this.now();
    if (!isPlannableEvent(event) || this.store.isEventDismissed(event.ref)) return false;
    if (event.seriesRef !== undefined && this.store.isSeriesExcluded(event.seriesRef)) return false;
    if (event.end !== undefined && Date.parse(event.end) <= now) return false;
    const id = this.port.newId();
    const mapped = toMeetingEvent(event);
    this.store.transaction(() => {
      this.store.insertMeeting({
        id, title: mapped.title, titleSet: true, source: "planned", status: "planned", generation: 0, bytes: 0, interrupted: false, awaitingCapture: false,
        nextActionNumber: 1, autoRecord: false, notesUnread: false, createdAt: now, updatedAt: now,
      });
      this.store.setEvent(id, mapped, { description: event.description ?? null, location: event.location ?? null, conferenceUrl: event.conferenceUrl ?? null });
    });
    this.port.changed();
    return true;
  }

  /**
   * Writes the calendar's values into a planned meeting's event, only when the user did not edit it and its row still has the version the sync
   * saw before it read (otherwise someone changed it while the calendar answered, and that change wins). Returns whether anything changed.
   */
  private async updatePlanned(found: MeetingRecord, event: CalendarEvent, readVersion: number | undefined): Promise<boolean> {
    const stored = this.store.getEvent(found.id);
    if (!stored || stored.origin !== "google" || stored.userEdited || readVersion !== stored.version) return false;
    const next = toMeetingEvent(event);
    const extras = { description: event.description ?? null, location: event.location ?? null, conferenceUrl: event.conferenceUrl ?? null };
    const startChanged = Date.parse(next.start) !== Date.parse(stored.start);
    if (!startChanged && sameEvent(next, stored, extras)) return false;
    this.store.setEvent(found.id, next, extras);
    this.port.patch(found, { title: next.title });
    if (otherAttendees(meetingAttendees(found.attendees, next)).length === 0) await this.withdrawBriefing(found);
    else if (startChanged) await this.rescheduleBriefing(found, next.start);
    return true;
  }

  /** A planned meeting whose event the calendar no longer lists inside the window it read: it was deleted there. */
  private async cancelVanished(events: readonly CalendarEvent[], read: { now: number; planned: ReadonlyMap<string, { ref: string; version: number }> }, result: CalendarSyncResult): Promise<void> {
    const listed = new Set(events.map((event) => event.ref));
    const windowEnd = read.now + CALENDAR_SYNC_WINDOW_MS;
    const now = this.now();
    for (const [meetingId, seen] of read.planned) {
      if (listed.has(seen.ref)) continue;
      const record = this.store.getMeeting(meetingId);
      const stored = this.store.getEvent(meetingId);
      if (!record || record.status !== "planned" || !stored || stored.ref !== seen.ref) continue;
      const start = Date.parse(stored.start);
      // Inside the window it must have been listed. One that already started may have been left out by how the calendar treats a running
      // event, so it goes only once it should be over.
      const gone = start > now ? start <= windowEnd : (stored.end !== undefined ? Date.parse(stored.end) : start + AUTO_RECORD_OPEN_MS) < now;
      if (!gone) continue;
      await this.port.removeMeeting(record, { dismiss: false });
      result.cancelled += 1;
    }
  }

  // MARK: Briefings

  /**
   * Writes the briefing of every planned meeting that has attendees, starts within a day, and whose time to write has come: one that has
   * none yet (only while `briefingAuto` is on), and one whose memo or context changed since it was written. The due ones are written side by side.
   */
  private async writeDueBriefings(): Promise<void> {
    const due = await this.port.line(() => {
      const settings = this.store.settings();
      if (this.stopped || !settings.briefings || !this.options.briefer) return [];
      const now = this.now();
      const ids: string[] = [];
      const planned = new Set<string>();
      for (const record of this.store.meetingsWithStatus("planned")) {
        planned.add(record.id);
        if (!this.briefingIsDue(record, settings, now)) continue;
        ids.push(record.id);
        this.briefingClaims.add(record.id);
      }
      // A meeting that started, ended, or was deleted has no briefing left to write again.
      for (const id of [...this.briefingStale.keys()]) if (!planned.has(id)) this.briefingStale.delete(id);
      for (const id of [...this.briefingFailures.keys()]) if (!planned.has(id)) this.briefingFailures.delete(id);
      return ids;
    });
    await Promise.all(due.map(async (meetingId) => {
      try {
        if (!this.stopped) await this.writeBriefing(meetingId, { automatic: true });
      } catch (error) {
        // The next sync tries again; between, the meeting is left alone so a primary that is down is not asked every clock check.
        this.briefingRetryAt.set(meetingId, this.now() + this.syncIntervalMs);
        this.log("meeting briefing failed", { meetingId, error: errorText(error) });
      } finally {
        this.briefingClaims.delete(meetingId);
      }
    }));
  }

  /** Whether a planned meeting's briefing should be written at this clock check: it is not being written, has guests, and its time has come. */
  private briefingIsDue(record: MeetingRecord, settings: MeetingSettings, now: number): boolean {
    if (this.briefings.has(record.id) || this.briefingClaims.has(record.id) || (this.briefingRetryAt.get(record.id) ?? 0) > now) return false;
    const event = this.store.getEvent(record.id);
    if (!event || otherAttendees(meetingAttendees(record.attendees, event)).length === 0) return false;
    const start = Date.parse(event.start);
    if (start <= now || start - now > BRIEFING_WINDOW_MS) return false;
    if (record.briefingItemId !== undefined) {
      // Written already: again only when the user's memo or context changed since, and has been left alone for a moment.
      const stale = this.briefingStale.get(record.id);
      return stale !== undefined && now - stale.at >= BRIEFING_REWRITE_QUIET_MS;
    }
    // Not written yet: only by itself when the user turned that on; otherwise the dock offers it and the user asks.
    if (!settings.briefingAuto) return false;
    const headStart = briefingHasUserMaterial(this.userMaterial(record)) ? BRIEFING_RESEARCH_HEAD_START_MS : BRIEFING_HEAD_START_MS;
    return now >= start - settings.briefingLeadMinutes * 60_000 - headStart;
  }

  /** What the user gave a meeting's briefing to work from: the meeting's own context, memo, and materials, and the standing instructions. */
  private userMaterial(record: MeetingRecord): { context?: string; memo?: string; instructions?: string; materials?: MeetingPromptMaterial[] } {
    const instructions = this.store.settings().briefingInstructions.trim();
    const materials = promptMaterials(this.store.materialsFor(record.id));
    return {
      ...(record.context ? { context: record.context } : {}),
      ...(record.memo ? { memo: record.memo } : {}),
      ...(instructions ? { instructions } : {}),
      ...(materials.length > 0 ? { materials } : {}),
    };
  }

  /**
   * A planned meeting's memo, context, or materials changed (called inside the line of changes). A briefing that is written already, or being
   * written now, read the old text: it is written again once the documents have been left alone for a moment. One not written yet
   * reads them when its time comes.
   */
  materialChanged(record: MeetingRecord): void {
    if (record.status !== "planned") return;
    if (record.briefingItemId === undefined && !this.briefings.has(record.id) && !this.briefingClaims.has(record.id)) return;
    this.briefingStale.set(record.id, { at: this.now() });
  }

  /**
   * Where a meeting's briefing run stands, for its summary: being written since when, or how the last run failed. Nothing for a meeting
   * that has neither.
   */
  briefingProgress(meetingId: string): { writing?: { since: number }; failure?: { at: number; reason: string } } {
    const run = this.briefings.get(meetingId);
    if (run) return { writing: { since: run.since } };
    const failure = this.briefingFailures.get(meetingId);
    return failure ? { failure } : {};
  }

  /** The automatic briefing, and `writeMeetingBriefing --wait`: starts a run and waits for it to post (or fail). */
  async writeBriefing(meetingId: string, options: BriefingOptions): Promise<void> {
    const run = await this.startBriefing(meetingId, options);
    await run.done;
  }

  /**
   * `writeMeetingBriefing`: claims the meeting and resolves as soon as its summary shows the briefing being written. `done` settles when
   * the run posts its briefing or fails; nothing needs to wait for it, because the failure stays on the summary (`briefingProgress`).
   * The primary is asked outside the line; the result is posted to arrive `briefingLeadMinutes` before the start (or at `deliverAt`; now
   * when that time has passed). Writing again replaces the one that has not arrived yet, through the same key. With the user's context,
   * memo, standing instructions, or `note`, the primary gathers for it with a Task, which takes minutes.
   */
  async startBriefing(meetingId: string, options: BriefingOptions): Promise<{ done: Promise<void> }> {
    const briefer = this.options.briefer;
    const controller = new AbortController();
    const prepared = await this.port.line(() => {
      const record = this.store.getMeeting(meetingId);
      if (!record) throw new MeetingError("meetingNotFound", `Meeting not found: ${meetingId}`);
      if (record.status !== "planned") throw new MeetingError("meetingWrongState", "Only a planned meeting can have a briefing.");
      if (!briefer) throw new MeetingError("meetingWriteFailed", "The briefing writer is not available.");
      if (this.stopped) throw new MeetingError("meetingWriteFailed", "The Host is stopping.");
      if (this.briefings.has(record.id)) throw new MeetingError("meetingWrongState", "A briefing is already being written for this meeting.");
      const event = this.store.getEvent(record.id);
      if (!event) throw new MeetingError("meetingWrongState", "The planned meeting has no event.");
      this.briefings.set(record.id, { controller, since: this.now() });
      this.briefingFailures.delete(record.id);
      this.port.changed();
      const attendees = meetingAttendees(record.attendees, event);
      const location = meetingLocation(record.location, event);
      return {
        title: event.title,
        // This run reads the documents as they are now: a change marked before it is answered by it, one marked during it is not.
        stale: this.briefingStale.get(record.id),
        request: {
          meetingId: record.id,
          title: event.title,
          start: event.start,
          attendees: otherAttendees(attendees).map((attendee) => attendee.name),
          ...(event.description ? { description: event.description } : {}),
          ...(location !== undefined ? { location } : {}),
          ...(event.conferenceUrl ? { conferenceUrl: event.conferenceUrl } : {}),
          pastMeetings: this.pastMeetings(record, { title: event.title, attendees }),
          ...this.userMaterial(record),
          ...(options.note?.trim() ? { note: options.note.trim() } : {}),
        },
      };
    });
    const done = this.finishBriefing(meetingId, controller, prepared, options);
    // A caller that does not wait leaves `done` alone; its failure is on the summary, not an unhandled rejection.
    done.catch(() => undefined);
    return { done };
  }

  private async finishBriefing(
    meetingId: string,
    controller: AbortController,
    prepared: { title: string; stale: { at: number } | undefined; request: MeetingBriefingRequest },
    options: BriefingOptions,
  ): Promise<void> {
    try {
      const briefer = this.options.briefer;
      if (!briefer) throw new MeetingError("meetingWriteFailed", "The briefing writer is not available.");
      const { body, sources } = await briefer.brief(prepared.request, controller.signal);
      await this.port.line(async () => {
        try {
          const record = this.store.getMeeting(meetingId);
          const event = this.store.getEvent(meetingId);
          // The meeting was cancelled, deleted, or started while the primary wrote: the briefing is dropped.
          if (this.stopped || controller.signal.aborted || !record || record.status !== "planned" || !event) return;
          const now = this.now();
          const start = Date.parse(event.start);
          if (options.automatic && start <= now) return;
          const lead = this.store.settings().briefingLeadMinutes * 60_000;
          const deliverAt = options.deliverAt ?? start - lead;
          try {
            const { item } = await this.options.mailbox.post({
              title: briefingMailTitle(prepared.title),
              body,
              key: briefingKey(record.id),
              ...(deliverAt > now + 1_000 ? { deliverAt } : {}),
              source: meetingSource(event.title, record.id),
            });
            this.port.patch(record, { briefingItemId: item.id });
          } catch (error) {
            throw new MeetingError("meetingWriteFailed", `The briefing could not be posted: ${errorText(error)}`);
          }
          this.briefingRetryAt.delete(record.id);
          if (sources && sources.length > 0) this.options.foundSources?.(record, sources);
          if (prepared.stale && this.briefingStale.get(record.id) === prepared.stale) this.briefingStale.delete(record.id);
        } finally {
          this.releaseBriefing(meetingId, controller);
        }
      });
    } catch (error) {
      const failure = error instanceof MeetingError ? error : new MeetingError("meetingWriteFailed", `The briefing could not be written: ${errorText(error)}`);
      await this.port.line(() => {
        this.releaseBriefing(meetingId, controller);
        // A run that was taken back (the meeting left, the Host stopped) did not fail; nothing is kept for it.
        if (this.stopped || controller.signal.aborted || this.store.getMeeting(meetingId)?.status !== "planned") return;
        this.briefingFailures.set(meetingId, { at: this.now(), reason: failure.message });
        this.port.changed();
      }).catch(() => undefined);
      throw failure;
    } finally {
      this.releaseBriefing(meetingId, controller);
    }
  }

  /** The run is over: the summary no longer shows it being written. Inside the line, so the change is published with it. */
  private releaseBriefing(meetingId: string, controller: AbortController): void {
    if (this.briefings.get(meetingId)?.controller !== controller) return;
    this.briefings.delete(meetingId);
    this.port.changed();
  }

  /**
   * Earlier meetings with an attendee in common or a similar title that have notes, newest first, up to five. A virtual meeting is a
   * practice talk with a persona, not a meeting held: its notes would read as decisions the attendees made.
   */
  private pastMeetings(record: MeetingRecord, event: { title: string; attendees: MeetingAttendee[] }): Array<{ title: string; date: string; summary: string; openActions: string[] }> {
    const events = this.store.allEvents();
    const found: Array<{ at: number; title: string; summary: string; openActions: string[] }> = [];
    for (const other of this.store.listMeetings()) {
      if (other.id === record.id || other.source === "planned" || other.virtual) continue;
      const notes = this.store.getNotes(other.id);
      if (!notes) continue;
      const otherEvent = events.get(other.id);
      const title = otherEvent?.title ?? other.title;
      if (!(sharesAttendee(otherAttendees(event.attendees), otherAttendees(meetingAttendees(other.attendees, otherEvent))) || similarTitle(event.title, title) || similarTitle(event.title, other.title))) continue;
      found.push({
        at: other.startedAt ?? (otherEvent ? Date.parse(otherEvent.start) : other.createdAt),
        title,
        summary: notes.summary.slice(0, 2_000),
        openActions: this.store.actionsFor(other.id).filter((action) => action.status !== "done").slice(0, 10).map(describeOwnedAction),
      });
    }
    return found.sort((a, b) => b.at - a.at).slice(0, BRIEFING_PAST_MEETINGS).map(({ at, ...rest }) => ({ ...rest, date: iso(at) }));
  }

  /** The event moved: a briefing that has not arrived yet arrives at the new time (now, when that has passed); one that arrived stays. */
  async rescheduleBriefing(record: MeetingRecord, start: string): Promise<void> {
    try {
      const item = await this.scheduledBriefing(record);
      if (!item) return;
      const startMs = Date.parse(start);
      const now = this.now();
      const deliverAt = startMs - this.store.settings().briefingLeadMinutes * 60_000;
      if (startMs <= now) await this.withdrawBriefing(record);
      else await this.options.mailbox.reschedule(item.id, deliverAt > now + 1_000 ? { deliverAt } : { now: true });
    } catch (error) {
      this.log("meeting briefing could not be moved", { meetingId: record.id, error: errorText(error) });
    }
  }

  /** The briefing lead changed: every briefing that has not arrived yet moves with it. */
  async leadChanged(): Promise<void> {
    for (const record of this.store.meetingsWithStatus("planned")) {
      const event = this.store.getEvent(record.id);
      if (event) await this.rescheduleBriefing(record, event.start);
    }
  }

  /**
   * The planned meeting is gone or has no one to brief: its briefing is taken back unless it arrived already. Also stops one being written.
   * A mailbox that fails is asked once more, so a briefing is not left to arrive for a meeting that no longer exists; a second failure is logged.
   */
  async withdrawBriefing(record: MeetingRecord): Promise<void> {
    this.briefings.get(record.id)?.controller.abort();
    if (this.briefings.delete(record.id)) this.port.changed();
    this.briefingFailures.delete(record.id);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const item = await this.scheduledBriefing(record);
        if (!item) return;
        await this.options.mailbox.remove(item.id).catch((error: unknown) => {
          if (!isInboxNotFound(error)) throw error;
        });
        if (this.store.getMeeting(record.id)) this.port.patch(record, { briefingItemId: null });
        return;
      } catch (error) {
        if (attempt === 2) this.log("meeting briefing could not be withdrawn", { meetingId: record.id, error: errorText(error) });
      }
    }
  }

  /**
   * The meeting's briefing if it is still waiting to arrive. A briefing the mailbox no longer has is forgotten; any other failure throws and
   * leaves `briefingItemId` as it is, so the briefing is looked for again later instead of being written a second time.
   */
  private async scheduledBriefing(record: MeetingRecord): Promise<InboxItem | undefined> {
    if (record.briefingItemId === undefined) return undefined;
    let item: InboxItem;
    try {
      item = await this.options.mailbox.get(record.briefingItemId);
    } catch (error) {
      if (!isInboxNotFound(error)) throw error;
      if (this.store.getMeeting(record.id)) this.port.patch(record, { briefingItemId: null });
      return undefined;
    }
    return item.state === "scheduled" ? item : undefined;
  }

  // MARK: Recording on its own

  /** Starts the recording of each planned meeting set to record that has reached its start, while the app is connected and nothing else is in the way. */
  private async recordDue(): Promise<void> {
    await this.port.line(async () => {
      const now = this.now();
      const due: Array<{ record: MeetingRecord; start: number }> = [];
      for (const record of this.store.meetingsWithStatus("planned")) {
        if (!record.autoRecord || this.autoRecordLeft.has(record.id)) continue;
        const event = this.store.getEvent(record.id);
        if (!event) continue;
        const start = Date.parse(event.start);
        const end = event.end !== undefined ? Date.parse(event.end) : start + AUTO_RECORD_OPEN_MS;
        if (now >= start && now < end) due.push({ record, start });
      }
      if (this.stopped || due.length === 0 || !this.port.hasWorker()) return;
      // Meetings that overlap and are all due: the one that started last is the one the user is in. It alone is started, the others are
      // left, so a later pass never switches away from it.
      due.sort((a, b) => a.start - b.start);
      const { record } = due[due.length - 1]!;
      const others = due.slice(0, -1).map((entry) => entry.record);
      const active = this.store.activeRecording();
      // The next meeting's automatic recording takes over from an automatic one; a recording the user started is theirs to hand over (the dock asks).
      if (active && !active.autoRecord) {
        for (const left of [...others, record]) this.autoRecordLeft.add(left.id);
        this.log("meeting auto-record left to the user", { meetingId: record.id, recordingId: active.id });
        return;
      }
      try {
        await this.port.startRecording(record, active !== undefined);
      } catch (error) {
        this.log("meeting auto-record could not start", { meetingId: record.id, error: errorText(error) });
        return;
      }
      for (const left of others) {
        this.autoRecordLeft.add(left.id);
        this.log("meeting auto-record skipped for a later meeting", { meetingId: left.id, recordingId: record.id });
      }
    });
  }

  // MARK: Live candidates

  /**
   * About every two minutes the app reports the live lines since the last report. The reply is immediate: the finder runs on its own and
   * its answer is merged through the line later, so a slow or failing primary never holds the capture. A report for an older generation,
   * or for a meeting no longer being captured, is dropped.
   */
  liveText(command: { meetingId: string; generation: number; lines: LiveLine[] }): void {
    const record = this.store.getMeeting(command.meetingId);
    if (!record || record.generation !== command.generation) {
      this.log("meeting live text dropped", { meetingId: command.meetingId, reason: record ? "older generation" : "meeting deleted" });
      return;
    }
    if ((record.status !== "recording" && record.status !== "paused") || !this.options.candidateFinder || !this.store.settings().liveCandidates) return;
    let state = this.live.get(record.id);
    if (state && state.generation !== record.generation) {
      // A new capture of the same meeting: the old one's lines and finder are dropped.
      this.finders.get(record.id)?.abort();
      state = undefined;
    }
    if (!state) {
      state = { generation: record.generation, pending: [], running: false };
      this.live.set(record.id, state);
    }
    state.pending = [...state.pending, ...command.lines].slice(-400);
    if (!state.running) void this.findCandidates(record.id, record.generation, state);
  }

  private async findCandidates(meetingId: string, generation: number, state: LiveState): Promise<void> {
    const finder = this.options.candidateFinder;
    if (!finder) return;
    state.running = true;
    try {
      while (state.pending.length > 0 && !this.stopped) {
        const lines = state.pending;
        state.pending = [];
        const request = await this.port.line(() => {
          const record = this.store.getMeeting(meetingId);
          if (!record || record.generation !== generation) return undefined;
          const event = this.store.getEvent(meetingId);
          const attendees = meetingAttendees(record.attendees, event);
          return {
            meetingId,
            title: event?.title ?? record.title,
            attendees: otherAttendees(attendees).map((attendee) => attendee.name),
            recent: liveLinesText(this.readableLines(lines, event?.title ?? record.title, attendees.map((attendee) => attendee.name))),
            known: (record.liveCandidates ?? []).map((candidate) => candidate.title),
          };
        });
        if (!request) break;
        if (request.recent === "") continue;
        const controller = new AbortController();
        this.finders.set(meetingId, controller);
        let found: LiveCandidate[];
        try {
          found = (await finder.find(request, controller.signal)).candidates;
          if (this.stopped) break;
        } catch (error) {
          // Never worth more than the capture: this stretch of text is given up on.
          if (!controller.signal.aborted) this.log("meeting live candidates failed", { meetingId, error: errorText(error) });
          continue;
        } finally {
          if (this.finders.get(meetingId) === controller) this.finders.delete(meetingId);
        }
        await this.port.line(() => this.mergeCandidates(meetingId, generation, found));
      }
    } catch (error) {
      this.log("meeting live candidates failed", { meetingId, error: errorText(error) });
    } finally {
      state.running = false;
      // Whatever ended the loop, this state is finished; a state of a newer generation is not touched.
      if (this.live.get(meetingId) === state) this.live.delete(meetingId);
    }
  }

  /** The live lines without the ones the unclear-text policy marks (a prompt said back, a loop, a repeated scrap), so the finder reads speech. */
  private readableLines(lines: readonly LiveLine[], title: string, attendeeNames: readonly string[]): LiveLine[] {
    const segments = lines.map((line) => ({ startMs: line.atMs, endMs: line.atMs, ...(line.speaker ? { speaker: line.speaker } : {}), text: line.text }));
    const flagged = flagUnclearSegments(segments, { vocabulary: attendeeNames, titles: [title] });
    return flagged.filter((segment) => segment.suspect !== true).map((segment) => ({ atMs: segment.startMs, ...(segment.speaker ? { speaker: segment.speaker } : {}), text: segment.text }));
  }

  /** New candidates join the meeting's list, newest last, without repeating a title and at most twenty. Only until the notes are written. */
  private mergeCandidates(meetingId: string, generation: number, found: readonly LiveCandidate[]): void {
    const record = this.store.getMeeting(meetingId);
    if (!record || record.generation !== generation || (record.status !== "recording" && record.status !== "paused" && record.status !== "transcribing" && record.status !== "waitingApp")) return;
    const known = record.liveCandidates ?? [];
    const keys = new Set(known.map((candidate) => candidateKey(candidate.title)));
    const added: LiveCandidate[] = [];
    for (const candidate of found) {
      const key = candidateKey(candidate.title);
      if (key === "" || keys.has(key)) continue;
      keys.add(key);
      added.push({ atMs: candidate.atMs, title: candidate.title.trim().slice(0, 300) });
    }
    if (added.length === 0) return;
    this.port.patch(record, { liveCandidates: [...known, ...added].slice(-LIVE_CANDIDATES_CAP) });
  }

  /** The meeting's notes were written: its candidates are cleared, so nothing more is found for it. */
  forgetLive(meetingId: string): void {
    this.finders.get(meetingId)?.abort();
    this.finders.delete(meetingId);
    this.live.delete(meetingId);
  }

  /** The meeting is deleted: whatever the planner was doing for it stops. Its briefing is taken back by `withdrawBriefing`. */
  forget(meetingId: string): void {
    this.forgetLive(meetingId);
    this.briefingRetryAt.delete(meetingId);
    this.briefingStale.delete(meetingId);
    this.autoRecordLeft.delete(meetingId);
  }
}

export const briefingKey = (meetingId: string): string => `meeting-brief:${meetingId}`;

/** The mailbox source of a meeting's posts: the meeting's title is what the item shows, `meetingId` is what opens it. */
export function meetingSource(title: string, meetingId: string): InboxSource {
  return { kind: "meeting", label: title, meetingId };
}

function toMeetingEvent(event: CalendarEvent): MeetingEvent {
  const title = event.title.replace(/\s+/g, " ").trim() || defaultMeetingTitle(Date.parse(event.start));
  return {
    title: title.slice(0, 300),
    start: event.start,
    ...(event.end !== undefined ? { end: event.end } : {}),
    // The user stays on the list, marked: the Hub shows them as 나 and the summary knows the user by them.
    attendees: event.attendees.slice(0, 100).map((attendee) => ({ name: attendee.name, ...(attendee.email ? { email: attendee.email } : {}), ...(attendee.self ? { self: true } : {}) })),
    origin: "google",
    ref: event.ref,
    ...(event.seriesRef !== undefined ? { seriesRef: event.seriesRef } : {}),
  };
}

/** Whether the calendar's event says what the stored one says, apart from its start. */
function sameEvent(next: MeetingEvent, stored: MeetingEventRecord, extras: { description: string | null; location: string | null; conferenceUrl: string | null }): boolean {
  return next.title === stored.title && (next.seriesRef ?? null) === (stored.seriesRef ?? null) && (next.end ?? null) === (stored.end ?? null) && sameAttendees(next.attendees, stored.attendees)
    && extras.description === (stored.description ?? null) && extras.location === (stored.location ?? null) && extras.conferenceUrl === (stored.conferenceUrl ?? null);
}

function sameAttendees(a: readonly MeetingAttendee[], b: readonly MeetingAttendee[]): boolean {
  return a.length === b.length && a.every((attendee, index) => attendee.name === b[index]?.name && (attendee.email ?? "") === (b[index]?.email ?? "") && (attendee.self === true) === (b[index]?.self === true));
}
