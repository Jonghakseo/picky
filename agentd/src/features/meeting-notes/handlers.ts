import type { WebSocket } from "ws";
import type { MeetingSummaryRequest, MeetingSummaryResult } from "../../domain/meeting.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type MeetingNotesCommandType = "summarizeMeetingTranscript";

/** Implemented by `MeetingNotesService`. Absent on child daemons. */
export interface MeetingNotesPort {
  summarize(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult>;
}

export interface MeetingNotesFeatureContext {
  socket: WebSocket;
  meetingNotes?: MeetingNotesPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const MEETING_NOTES_UNAVAILABLE = "Meeting notes are not available on this daemon";

/** Answers the asking socket only. A socket that closes before the answer stops the model call. */
export function meetingNotesCommandHandlers(ctx: MeetingNotesFeatureContext): CommandHandlersFor<MeetingNotesCommandType> {
  return {
    summarizeMeetingTranscript: async (command) => {
      if (!ctx.meetingNotes) {
        ctx.send(ctx.socket, { type: "meetingSummaryResult", commandId: command.id, ok: false, error: MEETING_NOTES_UNAVAILABLE });
        return;
      }
      const abort = new AbortController();
      const onClose = (): void => abort.abort();
      ctx.socket.once("close", onClose);
      try {
        const result = await ctx.meetingNotes.summarize({
          meetingId: command.meetingId,
          title: command.title,
          attendees: command.attendees,
          transcript: command.transcript,
          keptActions: command.keptActions,
          ...(command.memos && command.memos.length > 0 ? { memos: command.memos } : {}),
        }, abort.signal);
        ctx.send(ctx.socket, { type: "meetingSummaryResult", commandId: command.id, ok: true, result });
      } catch (error) {
        ctx.send(ctx.socket, {
          type: "meetingSummaryResult", commandId: command.id, ok: false,
          error: error instanceof Error && error.message ? error.message : String(error),
        });
      } finally {
        ctx.socket.off("close", onClose);
      }
    },
  };
}
