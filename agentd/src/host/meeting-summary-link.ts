import type { MeetingBriefer, MeetingCalendar, MeetingCandidateFinder, MeetingSummarizer } from "../domain/meeting.js";
import type { PrimaryClientLink } from "./primary-client-link.js";

/**
 * The Host's way to the primary's meeting summarizer (docs/meeting-mode-implementation.md, unit T3). The Host has no model of its own;
 * its client link to the primary sends `summarizeMeetingTranscript` and waits for the matching `meetingSummaryResult`
 * (`PrimaryClientLink.summarizeMeeting`). It rejects when the primary is not reachable, so a meeting stays `failed` with a reason
 * and `meeting-summarize` retries later.
 */
export function createMeetingSummarizer(link: Pick<PrimaryClientLink, "summarizeMeeting">): MeetingSummarizer {
  return {
    summarize: (request, signal) => link.summarizeMeeting(request, signal),
  };
}

/**
 * Step 2 links to the primary (calendar listing, briefing writer, live candidate finder). Placeholders until the primary side lands:
 * they reject, so sync and briefings report "not available" and live candidates stay empty.
 */
export function createMeetingCalendar(_link: PrimaryClientLink): MeetingCalendar {
  return { listEvents: () => Promise.reject(new Error("The calendar link is not available yet.")) };
}
export function createMeetingBriefer(_link: PrimaryClientLink): MeetingBriefer {
  return { brief: () => Promise.reject(new Error("The briefing writer is not available yet.")) };
}
export function createMeetingCandidateFinder(_link: PrimaryClientLink): MeetingCandidateFinder {
  return { find: () => Promise.reject(new Error("The live candidate finder is not available yet.")) };
}
