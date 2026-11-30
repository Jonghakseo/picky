import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

type FastTasks = { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined;

/**
 * The model chosen in Picky's settings, or else the Task fast tier's model, always asking for the least thinking the model
 * allows, whatever the fast tier's level is. Never Pi's default model. `purpose` names the job in the error.
 */
export function chosenOrFastModel(chosen: string | undefined, mainTasks: FastTasks, purpose: string): TextCompletionModelChoice {
  const pattern = chosen?.trim();
  if (pattern) return { pattern, thinking: "minimal" };
  const fast = mainTasks?.evaluation.fastSelection();
  if (!fast) throw new Error(`Picky's main model is not ready yet, so the Task fast model that ${purpose} is unknown.`);
  return { pattern: `${fast.provider}/${fast.model}`, thinking: "minimal" };
}

/** The model that names Pickles (`pickleAgent.autoNameModel`). A name needs no reasoning. */
export function pickleTitleModel(coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined, mainTasks: FastTasks): TextCompletionModelChoice {
  return chosenOrFastModel(coreSettings?.snapshot().settings["pickleAgent.autoNameModel"], mainTasks, "names Pickles");
}

