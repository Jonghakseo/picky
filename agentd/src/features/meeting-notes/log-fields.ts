// Log projection for the meeting notes slice. Transcript, notes, and event details are private, so only sizes are logged.
import type { EventEnvelope } from "../../protocol.js";

type MeetingNotesEvent = Extract<EventEnvelope, { type: "meetingSummaryResult" | "meetingCalendarEventsResult" | "meetingBriefingResult" | "meetingMaterialResult" | "meetingCandidatesResult" }>;

export function meetingNotesEventLogFields(event: MeetingNotesEvent): Record<string, string | number | undefined> {
  return { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, errorChars: event.error?.length, ...resultLogFields(event) };
}

/** What each answer carried, as sizes. */
function resultLogFields(event: MeetingNotesEvent): Record<string, string | number | undefined> {
  switch (event.type) {
    case "meetingSummaryResult": return { actions: event.result?.actions.length };
    case "meetingCalendarEventsResult": return { connected: event.connected === undefined ? undefined : event.connected ? 1 : 0, events: event.events?.length };
    case "meetingBriefingResult": return { bodyChars: event.result?.body.length, sources: event.result?.sources?.length };
    case "meetingMaterialResult": return { textChars: event.result?.text?.length, failure: event.result?.failure };
    case "meetingCandidatesResult": return { candidates: event.result?.candidates.length };
  }
}
