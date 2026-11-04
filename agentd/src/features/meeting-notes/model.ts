import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

/**
 * The model meeting notes run with: the one chosen in Picky's settings, or else the Task fast tier's model. The thinking
 * level is the fast tier's in both cases (there is no separate setting), the cheapest path Picky already chooses for
 * background work. Never Pi's default model, which follows Pi's own settings.
 */
export function meetingNotesModel(
  coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined,
  mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined,
): TextCompletionModelChoice {
  const chosen = coreSettings?.snapshot().settings["meetingNotes.model"].trim();
  const fast = mainTasks?.evaluation.fastSelection();
  if (chosen) return fast ? { pattern: chosen, thinking: fast.thinking } : { pattern: chosen };
  if (!fast) throw new Error("Picky's main model is not ready yet, so the Task fast model for meeting notes is unknown. Try again after the main agent starts.");
  return { pattern: `${fast.provider}/${fast.model}`, thinking: fast.thinking };
}
