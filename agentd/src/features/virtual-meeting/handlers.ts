import type { WebSocket } from "ws";
import type { MeetingReplyRequest } from "../../domain/meeting.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export type VirtualMeetingCommandType = "replyVirtualMeeting" | "cancelVirtualMeetingReply";

/** Implemented by `VirtualMeetingReplyService`. Absent on child daemons. */
export interface VirtualMeetingPort {
  reply(request: MeetingReplyRequest, onSentence: (text: string) => void, signal?: AbortSignal): Promise<void>;
}

export interface VirtualMeetingFeatureContext {
  socket: WebSocket;
  virtualMeetings?: VirtualMeetingPort;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const VIRTUAL_MEETING_UNAVAILABLE = "Virtual meeting replies are not available on this daemon";

/**
 * The replies running on each connection, by the command id that started them. The handlers are made for every command, so the
 * map lives here; a closed connection drops out of it with its socket.
 */
const running = new WeakMap<WebSocket, Map<string, AbortController>>();

function repliesOf(socket: WebSocket): Map<string, AbortController> {
  let replies = running.get(socket);
  if (!replies) {
    replies = new Map();
    running.set(socket, replies);
  }
  return replies;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/** Answers the asking socket only. A socket that closes stops every reply it asked for. */
export function virtualMeetingCommandHandlers(ctx: VirtualMeetingFeatureContext): CommandHandlersFor<VirtualMeetingCommandType> {
  return {
    replyVirtualMeeting: async (command) => {
      const result = (fields: { ok: boolean; sentences: number; cancelled?: boolean; error?: string }): void => {
        ctx.send(ctx.socket, { type: "virtualMeetingReplyResult", commandId: command.id, ...fields });
      };
      if (!ctx.virtualMeetings) {
        result({ ok: false, sentences: 0, error: VIRTUAL_MEETING_UNAVAILABLE });
        return;
      }
      const replies = repliesOf(ctx.socket);
      replies.get(command.id)?.abort();
      const abort = new AbortController();
      replies.set(command.id, abort);
      const onClose = (): void => abort.abort();
      ctx.socket.once("close", onClose);
      let index = 0;
      try {
        await ctx.virtualMeetings.reply({
          meetingId: command.meetingId,
          title: command.title,
          persona: command.persona,
          mode: command.mode,
          ...(command.context ? { context: command.context } : {}),
          ...(command.memo ? { memo: command.memo } : {}),
          ...(command.materials && command.materials.length > 0
            ? { materials: command.materials.map((material) => ({ title: material.title, ...(material.url ? { url: material.url } : {}), ...(material.text ? { text: material.text } : {}) })) }
            : {}),
          history: command.history,
          opening: command.opening,
        }, (text) => {
          if (abort.signal.aborted) return;
          ctx.send(ctx.socket, { type: "virtualMeetingReplySentence", commandId: command.id, index, text });
          index += 1;
        }, abort.signal);
        result(abort.signal.aborted ? { ok: false, sentences: index, cancelled: true } : { ok: true, sentences: index });
      } catch (error) {
        result(abort.signal.aborted ? { ok: false, sentences: index, cancelled: true } : { ok: false, sentences: index, error: errorText(error) });
      } finally {
        ctx.socket.off("close", onClose);
        if (replies.get(command.id) === abort) replies.delete(command.id);
      }
    },
    cancelVirtualMeetingReply: (command) => {
      running.get(ctx.socket)?.get(command.replyId)?.abort();
    },
  };
}
