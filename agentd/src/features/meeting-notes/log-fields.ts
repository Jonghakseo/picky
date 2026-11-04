// Log projection for the meeting notes slice. Transcript, notes, and event details are private, so only sizes are logged.
import type { EventEnvelope } from "../../protocol.js";

type MeetingNotesEvent = Extract<EventEnvelope, { type: "meetingSummaryResult" | "meetingCalendarEventsResult" | "meetingBriefingResult" | "meetingCandidatesResult" }>;

export function meetingNotesEventLogFields(event: MeetingNotesEvent): Record<string, string | number | undefined> {
  const base = { eventId: event.id, type: event.type, commandId: event.commandId, ok: event.ok ? 1 : 0, errorChars: event.error?.length };
  switch (event.type) {
    case "meetingSummaryResult": return { ...base, actions: event.result?.actions.length };
    case "meetingCalendarEventsResult": return { ...base, connected: event.connected === undefined ? undefined : event.connected ? 1 : 0, events: event.events?.length };
    case "meetingBriefingResult": return { ...base, bodyChars: event.result?.body.length };
    case "meetingCandidatesResult": return { ...base, candidates: event.result?.candidates.length };
  }
}
