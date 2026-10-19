import { isDeepStrictEqual } from "node:util";
import { logAgentd } from "../../local-log.js";
import type { ThinkingLevel } from "../../protocol-base.js";
import type { MainTaskModelsPort } from "../main-tasks/handlers.js";
import type { CoreSettingsStore } from "./core-settings-store.js";
import type { CoreSettingsApplyFailure } from "./core-settings-service.js";
import type { CoreSettingsValues } from "./schema.js";

/** The values the main agent runs with. */
export interface MainAgentSettingsPort {
  setMainAgentModel(pattern: string): Promise<void>;
  setMainAgentThinkingLevel(level: ThinkingLevel): Promise<void>;
  setMainAgentFastMode(enabled: boolean): void;
  setMainAgentDisplayName(name: string): void;
  /** `restore`: startup only, the set the last run ended with, which the stored main session was created with. */
  setDisabledBuiltinTools(names: readonly string[], options?: { restore?: boolean }): Promise<void>;
}

/** What the core settings drive on the primary daemon. */
export interface CoreSettingsTargets {
  mainAgent: MainAgentSettingsPort;
  /** Absent on a daemon that runs no Tasks (the mock runtime). */
  taskModels?: Pick<MainTaskModelsPort, "setPresetOverrides">;
  /** Where new Pickles start when nothing else picks a folder. */
  setDefaultCwd?: (cwd: string) => void;
}

/**
 * Applies the core settings that differ from `previous` (all of them when
 * there is no previous value: the first seed, or daemon startup). Each value is
 * applied on its own, so one failure is logged without blocking the others; the
 * stored value stays authoritative either way. Pickle defaults and notification
 * defaults are read when a Pickle is created, so nothing applies them here.
 *
 * At `startup` the disabled tools are restored rather than changed: turning a
 * tool off starts a new main session, but at startup the stored session already
 * belongs to the stored set.
 */
export async function applyCoreSettings(
  targets: CoreSettingsTargets,
  next: CoreSettingsValues,
  previous?: CoreSettingsValues,
  options: { startup?: boolean } = {},
): Promise<CoreSettingsApplyFailure[]> {
  const port = targets.mainAgent;
  const failures: CoreSettingsApplyFailure[] = [];
  const changed = <Key extends keyof CoreSettingsValues>(key: Key) => previous === undefined || !isDeepStrictEqual(previous[key], next[key]);
  const attempt = async (key: keyof CoreSettingsValues, apply: () => Promise<void> | void) => {
    if (!changed(key)) return;
    try {
      await apply();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logAgentd("core setting could not be applied", { key, error: message });
      failures.push({ key, message });
    }
  };
  await attempt("mainAgent.model", () => port.setMainAgentModel(next["mainAgent.model"]));
  await attempt("mainAgent.thinkingLevel", () => port.setMainAgentThinkingLevel(next["mainAgent.thinkingLevel"]));
  await attempt("mainAgent.fastMode", () => port.setMainAgentFastMode(next["mainAgent.fastMode"]));
  await attempt("mainAgent.displayName", () => port.setMainAgentDisplayName(next["mainAgent.displayName"]));
  await attempt("mainAgent.disabledBuiltinTools", () => port.setDisabledBuiltinTools(next["mainAgent.disabledBuiltinTools"], { restore: options.startup === true }));
  const { taskModels, setDefaultCwd } = targets;
  if (taskModels) await attempt("mainAgent.taskModelPresets", () => taskModels.setPresetOverrides(next["mainAgent.taskModelPresets"]));
  if (setDefaultCwd) await attempt("pickleAgent.defaultCwd", () => setDefaultCwd(next["pickleAgent.defaultCwd"]));
  return failures;
}

/**
 * Daemon startup: once the store has loaded, its values, with the defaults for
 * keys no client has set yet, win over the launch environment the Mac app
 * derived from its own copy. The daemon runs on the values it reports.
 */
export async function applyStoredCoreSettings(
  store: Pick<CoreSettingsStore, "ready" | "snapshot"> | undefined,
  targets: CoreSettingsTargets,
): Promise<void> {
  if (!store) return;
  await store.ready;
  await applyCoreSettings(targets, store.snapshot().settings, undefined, { startup: true });
}
