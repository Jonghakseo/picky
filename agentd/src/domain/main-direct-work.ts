/**
 * How much work the main agent does itself in one run before Picky reminds it to hand the rest to a Task
 * (docs/picky-task-routing-plan.md 13.5).
 *
 * The work routing rules are read once, before the first tool call. Nothing held the main agent to them
 * afterwards: a request that looked like a short check kept growing one call at a time, and the user could not
 * say anything else meanwhile. The count below is what turns "if it needs more steps, continue as a Task" into a
 * moment the model is told about.
 */

/**
 * The call whose result carries the reminder, and every such multiple after it.
 *
 * From 167 main turns of 2026-12-02 to 12-07: 94.6% made at most three calls a Task could have made, and
 * the turns that made a fifth were the ones that should have been handed off. Three would also have reminded
 * turns that finished in under ten seconds.
 */
export const MAIN_DIRECT_WORK_REMINDER_EVERY = 4;

/** Calls that belong to the conversation itself: asking, remembering, handing off. A Task could not make them. */
const CONVERSATION_TOOLS: ReadonlySet<string> = new Set([
  "Task",
  "pickle_delegation",
  "ask_user_question",
  "conversation_history",
  "session_recall",
  "manage_mcp_servers",
  "read_picky_user_guide",
  "copy_to_clipboard",
  "paste_from_clipboard",
  "todo_write",
  "inbox",
  "inbox_post",
]);

/** Tool families a Task worker has no full stand-in for (screen overlay, device control), or that finish at once. */
const CONVERSATION_TOOL_PREFIXES = ["vault_", "memory_", "google_", "picky_"] as const;

/** A shell command that runs the `picky` CLI: Chrome, another app, a Pickle, a meeting. Only the main agent may. */
const PICKY_CLI_INVOCATION = /(?:^|[\s;&|(`])picky\s+[a-z]/;

const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "bash_async"]);

/** Whether a Task worker could have made this call, so it counts toward the reminder. */
export function isDelegableMainToolCall(toolName: string, input: Readonly<Record<string, unknown>>): boolean {
  if (CONVERSATION_TOOLS.has(toolName)) return false;
  if (CONVERSATION_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))) return false;
  if (SHELL_TOOLS.has(toolName)) {
    const command = typeof input.command === "string" ? input.command : "";
    return !PICKY_CLI_INVOCATION.test(command);
  }
  return true;
}

/** The reminder for the `count`th delegable call of a run, or nothing when that call carries none. */
export function mainDirectWorkReminder(count: number): string | undefined {
  if (count < MAIN_DIRECT_WORK_REMINDER_EVERY || count % MAIN_DIRECT_WORK_REMINDER_EVERY !== 0) return undefined;
  return [
    `[Picky] You have made ${count} tool calls yourself in this turn, and the user cannot reach you while you work.`,
    "If you can answer from what you have, answer now.",
    "Otherwise make no further call yourself: create a Task with the goal and everything you found so far, and tell the user the work is in progress.",
    "Calls only you can make (`picky chrome`, `picky device`, other `picky` commands, questions to the user) are not counted and stay with you.",
  ].join(" ");
}
