import type { MeetingNotesCompleter } from "./summary-service.js";

/**
 * The mock runtime's answer (`PICKY_AGENTD_RUNTIME=mock`): deterministic, no model. Every transcript line of the form
 * `[mm:ss] speaker: ... action: <title>` becomes one action quoted from that line, the user's (`me`) when "me" said it and `unknown` otherwise (or one live candidate); the summary names the line count.
 * A briefing names the meeting title and the number of earlier meetings. A virtual meeting's notes carry feedback that names the line count.
 */
export const mockMeetingNotesCompleter: MeetingNotesCompleter = {
  async complete(input) {
    if (input.tool?.name === "submit_meeting_briefing") {
      const title = /^Meeting title: (.*)$/m.exec(input.prompt)?.[1] ?? "";
      const past = (input.prompt.match(/^- .+ \(.+\)$/gm) ?? []).length;
      return JSON.stringify({ body: `Mock briefing for ${title}: ${past} earlier meetings.` });
    }
    const transcript = /<transcript>\n([\s\S]*)\n<\/transcript>/.exec(input.prompt)?.[1] ?? "";
    const lines = transcript.split("\n").filter((line) => line.trim() !== "");
    const actions = lines.flatMap((line) => {
      const match = /^\[(\d+:\d{2}(?::\d{2})?)\][^\n]*?action:\s*(.+)$/i.exec(line);
      if (!match) return [];
      const quote = /^\[[^\]]*\]\s*(?:[^\s:]{1,20}:\s*)?(.*)$/.exec(line)?.[1] ?? match[2];
      const owner = /^\[[^\]]*\]\s*me:/.test(line) ? "me" : "unknown";
      return [{ title: (match[2] as string).trim(), owner, ownerName: null, time: match[1], quote }];
    });
    if (input.tool?.name === "submit_action_candidates") {
      return JSON.stringify({ candidates: actions.map((action) => ({ time: action.time, title: action.title })) });
    }
    const asksFeedback = Array.isArray(input.tool?.parameters.required) && (input.tool.parameters.required as unknown[]).includes("feedback");
    return JSON.stringify({
      suggestedTitle: null, summary: `Mock summary of ${lines.length} transcript lines.`, decisions: [], actions,
      ...(asksFeedback ? { feedback: `Mock feedback on ${lines.length} transcript lines.` } : {}),
    });
  },
};
