import type { MeetingBriefer, MeetingCalendar, MeetingCandidateFinder, MeetingSummarizer } from "../domain/meeting.js";
import type { MeetingMaterialReader } from "../domain/meeting-material.js";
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
 * The Host's way to the primary's calendar listing (`PrimaryClientLink.listMeetingCalendar`). It rejects when the primary is not
 * reachable; `connected: false` means no Google calendar is connected there.
 */
export function createMeetingCalendar(link: Pick<PrimaryClientLink, "listMeetingCalendar">): MeetingCalendar {
  return { listEvents: (input, signal) => link.listMeetingCalendar(input, signal) };
}

/** The briefing writer: the primary's meeting notes model, which may also read the user's memory there. */
export function createMeetingBriefer(link: Pick<PrimaryClientLink, "composeMeetingBriefing">): MeetingBriefer {
  return { brief: (request, signal) => link.composeMeetingBriefing(request, signal) };
}

/** Reads a link of a meeting's materials: a Task worker in the primary opens it with the user's own tools. */
export function createMeetingMaterialReader(link: Pick<PrimaryClientLink, "readMeetingMaterial">): MeetingMaterialReader {
  return { read: (request, signal) => link.readMeetingMaterial(request, signal) };
}

/** The live candidate finder: a small call to the primary's meeting notes model. */
export function createMeetingCandidateFinder(link: Pick<PrimaryClientLink, "findMeetingCandidates">): MeetingCandidateFinder {
  return { find: (request, signal) => link.findMeetingCandidates(request, signal) };
}
