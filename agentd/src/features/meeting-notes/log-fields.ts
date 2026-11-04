// Log projection for the meeting notes slice. Transcript and notes are private, so only sizes are logged.
import type { EventEnvelope } from "../../protocol.js";

export function meetingNotesEventLogFields(
  event: Extract<EventEnvelope, { type: "meetingSummaryResult" }>,
): Record<string, string | number | undefined> {
  return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, actions: event.result?.actions.length, errorChars: event.error?.length };
}
