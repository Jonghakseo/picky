import type { MeetingSummarizer } from "../domain/meeting.js";
import type { PrimaryClientLink } from "./primary-client-link.js";

/**
 * The Host's way to the primary's meeting summarizer (docs/meeting-mode-implementation.md, unit T3). The Host has no model of its own;
 * it sends `summarizeMeetingTranscript` over its client link to the primary and waits for `meetingSummaryResult`.
 *
 * Placeholder until unit T3 lands: it rejects, so a meeting stays `failed` with a reason and `meeting-summarize` retries later.
 */
export function createMeetingSummarizer(_link: PrimaryClientLink): MeetingSummarizer {
  return {
    summarize: () => Promise.reject(new Error("The meeting summarizer is not available yet.")),
  };
}
