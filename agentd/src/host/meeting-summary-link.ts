import type { MeetingSummarizer } from "../domain/meeting.js";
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
