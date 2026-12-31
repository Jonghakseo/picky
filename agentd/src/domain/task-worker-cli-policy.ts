/**
 * A Task worker does its own work: through the `picky` CLI it may inspect Picky and steer Pickles
 * that already exist, but it must not start another agent, loop back into the main agent, drive
 * the desktop, or change global settings (docs/picky-task-routing-plan.md section 8). Workers carry
 * `PICKY_TASK_WORKER=1`; this is a guard against accidental delegation, not a sandbox, since the
 * worker could unset its environment.
 */
export const TASK_WORKER_ENV_MARKER = "PICKY_TASK_WORKER";

const WORKER_ALLOWED_COMMANDS: ReadonlySet<string> = new Set([
  // Inspection.
  "whoami",
  "status",
  "pickle-list",
  "pickle-show",
  "model-list",
  "pickle-group-list",
  "settings-list",
  "settings-get",
  "mcp-list",
  "alarm-list",
  "calendar-list",
  "memory-list",
  "memory-search",
  "memory-show",
  // Meetings, read only: a Task that gathers for a briefing looks up earlier meetings. Nothing here records, edits, or hands off.
  "meeting-list",
  "meeting-show",
  "meeting-search",
  "meeting-transcript",
  "meeting-actions",
  "meeting-materials",
  // Existing Pickles: send input and tidy them. None of these starts a new agent. Stopping a Pickle
  // (`pickle-abort`), creating one, and changing dock groups stay with the main agent.
  "pickle-followup",
  "pickle-steer",
  "pickle-rename",
  "pickle-notify",
  "pickle-archive",
  "pickle-unarchive",
]);

export function taskWorkerCliRefusal(commandName: string, env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env[TASK_WORKER_ENV_MARKER] !== "1" || WORKER_ALLOWED_COMMANDS.has(commandName)) return undefined;
  return `\`picky ${commandName}\` is not available inside a Picky Task. Do the work yourself, or report status blocked with what you need.`;
}
