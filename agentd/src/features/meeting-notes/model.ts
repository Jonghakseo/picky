import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

/**
 * The model meeting notes run with: the Task fast tier's model and thinking level, the cheapest path Picky already chooses for
 * background work (memory cleanup falls back to the same). Never Pi's default model, which follows Pi's own settings.
 */
export function meetingNotesModel(mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined): TextCompletionModelChoice {
  const fast = mainTasks?.evaluation.fastSelection();
  if (!fast) throw new Error("Picky's main model is not ready yet, so the Task fast model for meeting notes is unknown. Try again after the main agent starts.");
  return { pattern: `${fast.provider}/${fast.model}`, thinking: fast.thinking };
}
