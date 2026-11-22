import type { CoreSettingsStore } from "../core-settings/core-settings-store.js";
import type { TextCompletionModelChoice } from "../../runtime/pi-text-completer.js";
import type { MainTaskEvaluationContext } from "../../runtime/task/picky-task-runtime.js";

/**
 * The model a virtual meeting talks with: the one chosen in Picky's settings (`virtualMeeting.model`), or else the Task fast tier's
 * model. A conversation needs a quick first word more than a deep answer, so the fast tier is the default, and its thinking is off, as
 * the main agent's is in the model bundles: the fast tier's own level is `high` in the bundles, which delays the first sentence, and a
 * model that counts reasoning in its output budget (`REPLY_MAX_TOKENS`) can spend all of it before a word. `minimal` is no lighter: a
 * provider maps it to a real effort (`low` on some), or raises it to its lowest level. A model that cannot turn thinking off is asked
 * for its lowest level instead (`PiTextStreamer`). The setting holds a model only, so there is no thinking level of the user's to follow.
 * Never Pi's default model.
 */
export function virtualMeetingModel(
  coreSettings: Pick<CoreSettingsStore, "snapshot"> | undefined,
  mainTasks: { evaluation: Pick<MainTaskEvaluationContext, "fastSelection"> } | undefined,
): TextCompletionModelChoice {
  const chosen = coreSettings?.snapshot().settings["virtualMeeting.model"].trim();
  if (chosen) return { pattern: chosen, thinking: "off" };
  const fast = mainTasks?.evaluation.fastSelection();
  if (!fast) throw new Error("Picky's main model is not ready yet, so the Task fast model for the virtual meeting is unknown. Try again after the main agent starts.");
  return { pattern: `${fast.provider}/${fast.model}`, thinking: "off" };
}
