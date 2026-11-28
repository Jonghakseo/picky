import type { MeetingCandidateRequest } from "../../domain/meeting.js";
import { LANGUAGE_FIELD, languageProperty } from "./language.js";
import type { MeetingSummaryTool } from "./summary-prompt.js";

export const MAX_CANDIDATES = 10;
/** A small call that runs every minute or so during a meeting. */
export const CANDIDATE_MAX_TOKENS = 1200;

export const MEETING_CANDIDATES_TOOL: MeetingSummaryTool = {
  name: "submit_action_candidates",
  description: "Submit the promises or requests found in the new transcript lines. Call it once. Do not answer in text.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: [LANGUAGE_FIELD, "candidates"],
    properties: {
      [LANGUAGE_FIELD]: languageProperty("the new transcript lines are written in"),
      candidates: {
        type: "array",
        maxItems: MAX_CANDIDATES,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["time", "title"],
          properties: {
            time: { type: "string", description: "The timestamp inside the brackets at the start of the line where it was said, copied exactly (for example 12:34)." },
            title: { type: "string", description: "Who will do what, in the transcript's language, as one short line." },
          },
        },
      },
    },
  },
};

export const MEETING_CANDIDATES_SYSTEM_PROMPT = [
  "You watch a live meeting transcript and pick out concrete promises and requests, that is, who will do what, so the user can handle them later.",
  "",
  "Lines look like [mm:ss] speaker: text, where \"me\" is the user and \"them\" is everyone else (minutes can pass 59). A line can lead with a name instead of me or them. Lines can contain recognition mistakes.",
  "",
  "Only list a concrete promise (\"I'll send the deck by Friday\") or a request that someone accepted or was clearly given. A topic that was merely discussed, an opinion, and a question are not candidates. An empty list is a good answer.",
  "",
  "Write each title as one short line that names who does what, in the same language the transcript lines are written in: English lines get English titles, Korean lines Korean titles. Never translate. Give the bracket timestamp of the line where it was said. Do not repeat anything listed under \"Already found\", even in other words. Do not invent anything the lines do not say.",
  "",
  "Submit the result by calling submit_action_candidates exactly once. Do not answer in text.",
].join("\n");

export function buildMeetingCandidatesPrompt(request: MeetingCandidateRequest): string {
  const sections = [`Meeting title: ${request.title.trim() || "(none)"}`];
  sections.push(request.attendees.length > 0 ? `Attendees:\n${request.attendees.map((name) => `- ${name}`).join("\n")}` : "Attendees: (not known)");
  if (request.known.length > 0) sections.push(`Already found (do not repeat):\n${request.known.map((title) => `- ${title}`).join("\n")}`);
  sections.push(`New transcript lines:\n<transcript>\n${request.recent}\n</transcript>`);
  return sections.join("\n\n");
}
