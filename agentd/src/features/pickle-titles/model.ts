import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

/**
 * The model that names Pickles: the one chosen in Picky's settings, or else the Task fast tier's model. A name needs no reasoning,
 * so it always asks for the least thinking the model allows, whatever the fast tier's level is. Never Pi's default model.
 */
export function pickleTitleModel(
  coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined,
  mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined,
): TextCompletionModelChoice {
  const chosen = coreSettings?.snapshot().settings["pickleAgent.autoNameModel"].trim();
  if (chosen) return { pattern: chosen, thinking: "minimal" };
  const fast = mainTasks?.evaluation.fastSelection();
  if (!fast) throw new Error("Picky's main model is not ready yet, so the Task fast model that names Pickles is unknown.");
  return { pattern: `${fast.provider}/${fast.model}`, thinking: "minimal" };
}
