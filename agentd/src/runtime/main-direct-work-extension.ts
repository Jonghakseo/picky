import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { isDelegableMainToolCall, mainDirectWorkReminder } from "../domain/main-direct-work.js";
import { logAgentd } from "../local-log.js";
import { MAIN_TASK_TOOL } from "./main-task-tools.js";

export const MAIN_DIRECT_WORK_EXTENSION_NAME = "picky-main-direct-work";

/**
 * Reminds the main agent to hand work to a Task once it has made several calls itself in one run.
 *
 * The reminder is appended to a tool result, so it is stored with the conversation and stays where it was
 * written: later requests read the same text at the same place, and the prompt cache is kept. Calls a Task could
 * not make are not counted (`isDelegableMainToolCall`). Creating a Task starts the count again, since the work
 * left the main agent at that point.
 *
 * `taskAvailable` is read per result: with the Task tool turned off in settings there is nothing to hand to.
 */
export function createMainDirectWorkExtension(taskAvailable: () => boolean): InlineExtension {
  return {
    name: MAIN_DIRECT_WORK_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      let count = 0;
      pi.on("agent_start", () => {
        count = 0;
      });
      pi.on("tool_result", (event) => {
        // Calls a tool issued (a codemode script) belong to the one call the model made.
        if (event.parentToolCallId !== undefined) return undefined;
        if (event.toolName === MAIN_TASK_TOOL) {
          count = 0;
          return undefined;
        }
        if (!taskAvailable() || !isDelegableMainToolCall(event.toolName, event.input)) return undefined;
        count += 1;
        const reminder = mainDirectWorkReminder(count);
        if (!reminder) return undefined;
        logAgentd("main direct work reminder", { calls: count, tool: event.toolName });
        return { content: [...event.content, { type: "text" as const, text: reminder }] };
      });
    },
  };
}
