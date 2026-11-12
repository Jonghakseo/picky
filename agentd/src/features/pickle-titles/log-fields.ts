// Log projection for the Pickle naming slice. The message and the name are the user's words, so only sizes are logged.
import type { EventEnvelope } from "../../protocol.js";

export function pickleTitlesEventLogFields(event: Extract<EventEnvelope, { type: "pickleTitleResult" }>): Record<string, string | number | undefined> {
  return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, titleChars: event.title?.length, skipped: event.skipped, errorChars: event.error?.length };
}
