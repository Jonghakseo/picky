import type { WebSocket } from "ws";
import type {
  CalendarEvent, MeetingBriefingRequest, MeetingBriefingResult, MeetingCandidateRequest, MeetingCandidateResult, MeetingSummaryRequest, MeetingSummaryResult,
} from "../../domain/meeting.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type MeetingNotesCommandType = "summarizeMeetingTranscript" | "listMeetingCalendarEvents" | "composeMeetingBriefing" | "findMeetingActionCandidates";

/** Implemented by `MeetingNotesService`. Absent on child daemons. */
export interface MeetingNotesPort {
  summarize(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult>;
  listCalendarEvents(input: { from: string; to: string }, signal?: AbortSignal): Promise<{ connected: boolean; events: CalendarEvent[] }>;
  writeBriefing(request: MeetingBriefingRequest, signal?: AbortSignal): Promise<MeetingBriefingResult>;
  findCandidates(request: MeetingCandidateRequest, signal?: AbortSignal): Promise<MeetingCandidateResult>;
}

export interface MeetingNotesFeatureContext {
  socket: WebSocket;
  meetingNotes?: MeetingNotesPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const MEETING_NOTES_UNAVAILABLE = "Meeting notes are not available on this daemon";

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/** Answers the asking socket only. A socket that closes before the answer stops the model call. */
export function meetingNotesCommandHandlers(ctx: MeetingNotesFeatureContext): CommandHandlersFor<MeetingNotesCommandType> {
  /** Runs one request with the abort-on-close rule; `answer` and `fail` build the event for the command's own reply type. */
  async function serve<T>(run: (port: MeetingNotesPort, signal: AbortSignal) => Promise<T>, answer: (value: T) => EventPayload, fail: (error: string) => EventPayload): Promise<void> {
    if (!ctx.meetingNotes) {
      ctx.send(ctx.socket, fail(MEETING_NOTES_UNAVAILABLE));
      return;
    }
    const abort = new AbortController();
    const onClose = (): void => abort.abort();
    ctx.socket.once("close", onClose);
    try {
      ctx.send(ctx.socket, answer(await run(ctx.meetingNotes, abort.signal)));
    } catch (error) {
      ctx.send(ctx.socket, fail(errorText(error)));
    } finally {
      ctx.socket.off("close", onClose);
    }
  }

  return {
    summarizeMeetingTranscript: (command) => serve(
      (port, signal) => port.summarize({
        meetingId: command.meetingId,
        title: command.title,
        attendees: command.attendees,
        ...(command.user ? { user: command.user } : {}),
        ...(command.voiceNames && command.voiceNames.length > 0 ? { voiceNames: command.voiceNames } : {}),
        transcript: command.transcript,
        keptActions: command.keptActions,
        ...(command.memo ? { memo: command.memo } : {}),
        ...(command.context ? { context: command.context } : {}),
      }, signal),
      (result) => ({ type: "meetingSummaryResult", commandId: command.id, ok: true, result }),
      (error) => ({ type: "meetingSummaryResult", commandId: command.id, ok: false, error }),
    ),
    listMeetingCalendarEvents: (command) => serve(
      (port, signal) => port.listCalendarEvents({ from: command.from, to: command.to }, signal),
      ({ connected, events }) => ({ type: "meetingCalendarEventsResult", commandId: command.id, ok: true, connected, events }),
      (error) => ({ type: "meetingCalendarEventsResult", commandId: command.id, ok: false, error }),
    ),
    composeMeetingBriefing: (command) => serve(
      (port, signal) => port.writeBriefing({
        meetingId: command.meetingId,
        title: command.title,
        start: command.start,
        attendees: command.attendees,
        ...(command.description ? { description: command.description } : {}),
        ...(command.location ? { location: command.location } : {}),
        ...(command.conferenceUrl ? { conferenceUrl: command.conferenceUrl } : {}),
        pastMeetings: command.pastMeetings,
        ...(command.context ? { context: command.context } : {}),
        ...(command.memo ? { memo: command.memo } : {}),
        ...(command.instructions ? { instructions: command.instructions } : {}),
        ...(command.note ? { note: command.note } : {}),
      }, signal),
      (result) => ({ type: "meetingBriefingResult", commandId: command.id, ok: true, result }),
      (error) => ({ type: "meetingBriefingResult", commandId: command.id, ok: false, error }),
    ),
    findMeetingActionCandidates: (command) => serve(
      (port, signal) => port.findCandidates({
        meetingId: command.meetingId, title: command.title, attendees: command.attendees, recent: command.recent, known: command.known,
      }, signal),
      (result) => ({ type: "meetingCandidatesResult", commandId: command.id, ok: true, result }),
      (error) => ({ type: "meetingCandidatesResult", commandId: command.id, ok: false, error }),
    ),
  };
}
