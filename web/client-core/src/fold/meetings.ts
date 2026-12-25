/**
 * The Host's meetings, and the ones a page has open in full (`PickyMeetingStore`). The Host sends its whole list after every change;
 * a meeting in full is asked for when a page opens it and again when the list shows a newer one.
 */
import type { MeetingDetail, MeetingPersona, MeetingSettings, MeetingSummary } from "@src/domain/meeting";
import type { HostFrame } from "../host/host-client";
import type { MeetingsState, MeetingState, MeetingTopic } from "../page/protocol";
import { HostList } from "../topics/first-of";

/** Three quarters of what one message may weigh; the personas and the settings share the rest. */
const MEETINGS_SHARE = { bytes: 384 * 1024, count: 400 };

export interface MeetingsHandlers {
  onChanged(topic: "meetings" | MeetingTopic): void;
  /** Asks the Host for one meeting in full. */
  read(meetingId: string): Promise<MeetingDetail>;
  /** Somebody watches the topic of this meeting. */
  isOpen(meetingId: string): boolean;
}

export class Meetings {
  private list = new HostList<MeetingSummary>(MEETINGS_SHARE);
  private settings: MeetingSettings | null = null;
  private personas: MeetingPersona[] = [];
  private loaded = false;
  private revision = -1;
  private readonly details = new Map<string, MeetingDetail>();
  /** By the connection it was asked on. */
  private readonly reading = new Map<string, number>();
  /** The version of the meeting the Host would not say. */
  private readonly failed = new Map<string, string>();
  private connection = 0;

  constructor(private readonly handlers: MeetingsHandlers) {}

  state(): MeetingsState {
    return { loaded: this.loaded, meetings: this.list.page(), unreadNotes: this.list.all.filter(({ status, notesUnread }) => status === "ready" && notesUnread).length, settings: this.settings, personas: this.personas };
  }

  /** Every one, in the Host's order. */
  get all(): readonly MeetingSummary[] {
    return this.list.all;
  }

  get hostSettings(): MeetingSettings | null {
    return this.settings;
  }

  page(from: number) {
    return this.list.page(from);
  }

  /** What a page that opened the meeting sees. Reading it asks for what is missing. */
  detail(meetingId: string): MeetingState {
    const summary = this.list.get(meetingId);
    if (!summary) return { availability: this.loaded ? "missing" : "loading" };
    this.readIfBehind(meetingId);
    const held = this.details.get(meetingId);
    // Its read mark changes without a new version, and the list has it.
    if (held) return { availability: "ready", meeting: { ...held, notesUnread: summary.notesUnread } };
    return { availability: this.failed.has(meetingId) ? "failed" : "loading" };
  }

  /** A page opened the meeting: one that could not be read is tried again. */
  opened(meetingId: string): void {
    if (!this.failed.delete(meetingId)) return;
    this.readIfBehind(meetingId);
    this.handlers.onChanged(`meeting/${meetingId}`);
  }

  receive(frame: HostFrame): void {
    if (frame.type === "meetingCommandResult") {
      const { meeting } = frame as HostFrame & { meeting?: MeetingDetail };
      if (meeting && this.handlers.isOpen(meeting.id)) this.take(meeting);
      return;
    }
    if (frame.type !== "meetingsSnapshot") return;
    const { revision, meetings, settings, personas = [] } = frame as HostFrame & { revision: number; meetings: MeetingSummary[]; settings: MeetingSettings; personas?: MeetingPersona[] };
    if (revision < this.revision) return;
    this.revision = revision;
    this.loaded = true;
    const before = this.list.all;
    this.list.replace(meetings);
    this.settings = settings;
    this.personas = personas;
    this.handlers.onChanged("meetings");
    const known = new Map(before.map((meeting) => [meeting.id, meeting]));
    for (const id of new Set([...known.keys(), ...meetings.map((meeting) => meeting.id)])) {
      if (!this.list.get(id)) this.forget(id);
      if (this.list.get(id) !== known.get(id)) this.handlers.onChanged(`meeting/${id}`);
    }
  }

  /** Nothing the Host said before is still true; the next connection starts with a whole list. */
  disconnected(): void {
    if (!this.loaded) return;
    const open = [...this.details.keys(), ...this.reading.keys(), ...this.failed.keys()];
    this.connection += 1;
    this.loaded = false;
    this.revision = -1;
    this.list = new HostList<MeetingSummary>(MEETINGS_SHARE);
    this.settings = null;
    this.personas = [];
    this.details.clear();
    this.reading.clear();
    this.failed.clear();
    this.handlers.onChanged("meetings");
    for (const id of new Set(open)) this.handlers.onChanged(`meeting/${id}`);
  }

  private forget(meetingId: string): void {
    this.details.delete(meetingId);
    this.failed.delete(meetingId);
  }

  private take(meeting: MeetingDetail): void {
    const held = this.details.get(meeting.id);
    // An answer can come after that of a later change.
    if (held && Date.parse(held.updatedAt) > Date.parse(meeting.updatedAt)) return;
    this.details.set(meeting.id, meeting);
    this.failed.delete(meeting.id);
    this.handlers.onChanged(`meeting/${meeting.id}`);
  }

  private readIfBehind(meetingId: string): void {
    const summary = this.list.get(meetingId);
    if (!summary || this.reading.has(meetingId) || this.failed.get(meetingId) === summary.updatedAt) return;
    const held = this.details.get(meetingId);
    if (held && Date.parse(held.updatedAt) >= Date.parse(summary.updatedAt)) return;
    const { connection } = this;
    this.reading.set(meetingId, connection);
    this.handlers.read(meetingId).then(
      (meeting) => { if (connection === this.connection) this.take(meeting); },
      () => { if (connection === this.connection) this.failed.set(meetingId, summary.updatedAt); },
    ).finally(() => {
      if (connection !== this.connection) return;
      this.reading.delete(meetingId);
      // It may be behind again: whoever watches reads it, which asks once more.
      this.handlers.onChanged(`meeting/${meetingId}`);
    });
  }
}
