import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";
import { chosenOrFastModel } from "../pickle-titles/model.js";

/**
 * The model that decides how a message sent to a working Pickle is delivered (`pickleAgent.autoRouteModel`). Kept apart from the
 * naming model: a wrong decision stops the Pickle's work, so the user may want a stronger model here than for names.
 */
export function pickleInputRouteModel(coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined, mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined): TextCompletionModelChoice {
  return chosenOrFastModel(coreSettings?.snapshot().settings["pickleAgent.autoRouteModel"], mainTasks, "decides how a message reaches a Pickle");
}
