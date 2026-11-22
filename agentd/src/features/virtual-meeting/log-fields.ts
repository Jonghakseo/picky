// Log projection for the virtual meeting slice. What the user and the persona say is private, so only sizes are logged.
import type { EventEnvelope, parseCommand } from "../../protocol.js";

type VirtualMeetingCommand = Extract<ReturnType<typeof parseCommand>, { type: "replyVirtualMeeting" | "cancelVirtualMeetingReply" }>;
type VirtualMeetingEvent = Extract<EventEnvelope, { type: "virtualMeetingReplySentence" | "virtualMeetingReplyResult" }>;

export function virtualMeetingCommandLogFields(command: VirtualMeetingCommand): Record<string, string | number | undefined> {
  if (command.type === "cancelVirtualMeetingReply") return { commandId: command.id, type: command.type, replyId: command.replyId };
  return {
    commandId: command.id, type: command.type, meetingId: command.meetingId, mode: command.mode, opening: command.opening ? 1 : 0,
    historyLines: command.history.length, historyChars: command.history.reduce((sum, line) => sum + line.text.length, 0),
    personaChars: command.persona.description.length, materials: command.materials?.length,
  };
}

export function virtualMeetingEventLogFields(event: VirtualMeetingEvent): Record<string, string | number | undefined> {
  if (event.type === "virtualMeetingReplySentence") return { eventId: event.id, type: event.type, commandId: event.commandId, index: event.index, textChars: event.text.length };
  return {
    eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, sentences: event.sentences,
    cancelled: event.cancelled ? 1 : undefined, errorChars: event.error?.length,
  };
}
