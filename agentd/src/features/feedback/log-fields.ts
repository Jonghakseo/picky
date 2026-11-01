// Log projections for the feedback slice. The report text never reaches the log, only its length.
import type { EventEnvelope } from "../../protocol.js";

export function feedbackEventLogFields(
  event: Extract<EventEnvelope, { type: "feedbackSubmissionRequested" | "feedbackSubmissionAck" }>,
): Record<string, string | number | undefined> {
  if (event.type === "feedbackSubmissionAck") return { eventId: event.id, type: event.type, commandId: event.commandId, feedbackId: event.feedbackId };
  return {
    eventId: event.id,
    type: event.type,
    requestId: event.requestId,
    category: event.category,
    diagnostics: event.diagnostics,
    messageChars: event.message.length,
    attachments: event.attachmentPaths.length,
    caller: event.caller,
  };
}
