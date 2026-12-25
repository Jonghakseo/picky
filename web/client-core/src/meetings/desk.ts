/** Which meetings the dock may bring back, and whose card is open (the state of PickyMeetingHUDController.swift), one for all displays. */
import type { MeetingStatus, MeetingSummary } from "@src/domain/meeting";
import type { MeetingDeskState } from "../page/protocol";

const EMPTY: MeetingDeskState = { observed: [], continued: [], openedFailures: [], declined: [], dismissed: [], card: null };
/** The card of a call is no meeting yet. A meeting's id never begins with it. */
export const CALL_PREFIX = "call:";
type List = Exclude<keyof MeetingDeskState, "card">;

const isRecording = (status: MeetingStatus): boolean => status === "recording" || status === "paused";
const isWorkedOn = (status: MeetingStatus): boolean => status === "transcribing" || status === "waitingApp" || status === "summarizing";

export interface MeetingDeskHandlers {
  changed(): void;
  /** First notes, or a continued conversation's new ones, are ready while the user can see no dock. */
  notesReady(meeting: MeetingSummary): void;
}

export class MeetingDesk {
  state: MeetingDeskState = EMPTY;
  private statuses = new Map<string, MeetingStatus>();

  constructor(private readonly handlers: MeetingDeskHandlers) {}

  /** One more look at the Host's list. */
  listed(meetings: readonly MeetingSummary[]): void {
    const { observed, continued } = this.kept(meetings);
    this.change({ observed: [...observed], continued: [...continued] });
    for (const meeting of meetings) {
      const before = this.statuses.get(meeting.id);
      const isNews = meeting.status === "ready" && (meeting.notesUnread || continued.has(meeting.id)) && observed.has(meeting.id);
      if (isNews && before !== undefined && before !== "ready") this.handlers.notesReady(meeting);
    }
    this.statuses = new Map(meetings.map(({ id, status }) => [id, status]));
    const shown = this.state.card?.meetingId;
    const held = meetings.find(({ id }) => id === shown);
    // A meeting that is gone or failed has no card.
    if (shown !== undefined && !shown.startsWith(CALL_PREFIX) && (!held || held.status === "failed")) this.change({ card: null });
  }

  /** The meetings the dock may bring back, and the conversations among them that go on, after this look. */
  private kept(meetings: readonly MeetingSummary[]): { observed: Set<string>; continued: Set<string> } {
    const observed = new Set(this.state.observed);
    const continued = new Set(this.state.continued.filter((id) => meetings.some((meeting) => meeting.id === id)));
    for (const { id, status, hasNotes, virtual } of meetings) {
      if (isRecording(status)) {
        observed.add(id);
        if (virtual && hasNotes) continued.add(id);
      } else if (isWorkedOn(status)) {
        // Notes written again belong to a meeting the user looks at in the Hub. A continued conversation only keeps its old ones meanwhile.
        if (!hasNotes) observed.add(id);
        else if (!virtual) observed.delete(id);
      }
    }
    return { observed, continued };
  }

  openCard(meetingId: string, display: string): void {
    const shown = this.state.card?.meetingId;
    if (shown !== undefined && shown !== meetingId) this.notesSeen(shown);
    this.change({ card: { meetingId, display } });
  }

  closeCard(): void {
    if (this.state.card) this.notesSeen(this.state.card.meetingId);
    this.change({ card: null });
  }

  /** The call ended, or the user said no to it: its card goes. */
  callChanged(callId: string | undefined): void {
    const shown = this.state.card?.meetingId;
    if (shown?.startsWith(CALL_PREFIX) && (shown !== `${CALL_PREFIX}${callId}` || this.state.dismissed.includes(shown))) this.change({ card: null });
  }

  /** On its card, or in the Hub. Notes that are still being written were not seen. */
  notesSeen(meetingId: string): void {
    if (this.statuses.get(meetingId) === "ready" && this.state.continued.includes(meetingId)) this.change({ continued: this.state.continued.filter((id) => id !== meetingId) });
  }

  note(list: List, meetingId: string): void {
    this.change({ [list]: [...new Set([...this.state[list], meetingId])] });
  }

  private change(part: Partial<MeetingDeskState>): void {
    const next = { ...this.state, ...part };
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    this.handlers.changed();
  }
}
