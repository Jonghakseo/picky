// Log projection for the auto delivery slice. The message is the user's words, so only the decision and sizes are logged.
import type { EventEnvelope } from "../../protocol.js";

export function pickleInputRoutesEventLogFields(event: Extract<EventEnvelope, { type: "pickleInputRouteResult" }>): Record<string, string | number | undefined> {
  return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, route: event.route, skipped: event.skipped, errorChars: event.error?.length };
}
