import type { MeetingNotesCompleter } from "./summary-service.js";

/**
 * The mock runtime's answer (`PICKY_AGENTD_RUNTIME=mock`): deterministic, no model. Every transcript line of the form
 * `[mm:ss] speaker: ... action: <title>` becomes one `mine` action quoted from that line; the summary names the line count.
 */
export const mockMeetingNotesCompleter: MeetingNotesCompleter = {
  async complete(input) {
    const transcript = /<transcript>\n([\s\S]*)\n<\/transcript>/.exec(input.prompt)?.[1] ?? "";
    const lines = transcript.split("\n").filter((line) => line.trim() !== "");
    const actions = lines.flatMap((line) => {
      const match = /^\[(\d+:\d{2}(?::\d{2})?)\][^\n]*?action:\s*(.+)$/i.exec(line);
      if (!match) return [];
      const quote = /^\[[^\]]*\]\s*(?:[^\s:]{1,20}:\s*)?(.*)$/.exec(line)?.[1] ?? match[2];
      return [{ title: (match[2] as string).trim(), kind: "mine", time: match[1], quote }];
    });
    return JSON.stringify({ suggestedTitle: null, summary: `Mock summary of ${lines.length} transcript lines.`, decisions: [], actions });
  },
};
