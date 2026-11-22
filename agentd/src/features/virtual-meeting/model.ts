import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

/**
 * The model a virtual meeting talks with: the one chosen in Picky's settings (`virtualMeeting.model`), or else the Task fast tier's
 * model. A conversation needs a quick first word more than a deep answer, so the fast tier is the default. The thinking level is the
 * fast tier's in both cases, as for meeting notes. Never Pi's default model.
 */
export function virtualMeetingModel(
  coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined,
  mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined,
): TextCompletionModelChoice {
  const chosen = coreSettings?.snapshot().settings["virtualMeeting.model"].trim();
  const fast = mainTasks?.evaluation.fastSelection();
  if (chosen) return fast ? { pattern: chosen, thinking: fast.thinking } : { pattern: chosen };
  if (!fast) throw new Error("Picky's main model is not ready yet, so the Task fast model for the virtual meeting is unknown. Try again after the main agent starts.");
  return { pattern: `${fast.provider}/${fast.model}`, thinking: fast.thinking };
}
