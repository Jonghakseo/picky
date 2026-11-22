import type { RuntimeTextStreamer } from "../../runtime/types.js";

/**
 * The mock runtime's conversation (`PICKY_AGENTD_RUNTIME=mock`): no model. It answers the user's last line in two sentences, handed
 * over a few characters at a time as a model would, so the sentence streaming runs end to end in tests and smoke runs. A user line
 * that says `fail` makes it fail.
 */
export const mockVirtualMeetingStreamer: RuntimeTextStreamer = {
  async stream(input, onText) {
    const last = input.messages.at(-1)?.text.split("\n\n").at(-1)?.trim() ?? "";
    if (/^fail\b/i.test(last)) throw new Error("Mock model failure.");
    const agenda = /<agenda>\n([\s\S]*?)\n<\/agenda>/.exec(input.system)?.[1] ?? "";
    const reply = last.startsWith("(")
      ? `Mock opening on ${agenda}. What would you like to start with?`
      : `Mock reply to ${JSON.stringify(last)}. What else is on your mind?`;
    for (let index = 0; index < reply.length; index += 7) {
      if (input.signal?.aborted) break;
      onText(reply.slice(index, index + 7));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (input.signal?.aborted) {
      const error = new Error("The model reply was cancelled.");
      error.name = "AbortError";
      throw error;
    }
  },
};
