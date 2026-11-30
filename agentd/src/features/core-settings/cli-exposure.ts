import { workingDirectoryProblem } from "../../application/working-directory.js";
import { ThinkingLevelSchema } from "../../protocol-base.js";
import { SettingsControlError } from "../settings/settings-control-broker.js";
import type { CoreSettingKey, CoreSettingsPatch, CoreSettingsValues } from "./schema.js";

/**
 * How the `picky settings` commands and the main agent see the core settings
 * the daemon owns. Ported unchanged from the Mac app's
 * `PickySettingsCLIExposure` when these keys moved to the daemon, so
 * metadata, access rules, error codes, and result shapes stay the same for
 * callers (docs/multi-platform-plan.md section 5.3).
 */
export interface CoreSettingCliEntry {
  key: CoreSettingKey;
  type: "bool" | "string" | "enum";
  choices?: readonly string[];
  writable: boolean;
  mainAgentAllowed: boolean;
  supportsToggle: boolean;
  restartRequired: boolean;
  description: string;
}

const thinkingLevels = ThinkingLevelSchema.options;

export const CORE_SETTING_CLI_ENTRIES: readonly CoreSettingCliEntry[] = [
  { key: "mainAgent.model", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Main agent model pattern." },
  { key: "mainAgent.thinkingLevel", type: "enum", choices: thinkingLevels, writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Main agent thinking level." },
  // Fast mode costs more, so only the user may change it, never the main agent itself.
  { key: "mainAgent.fastMode", type: "bool", writable: true, mainAgentAllowed: false, supportsToggle: true, restartRequired: false, description: "Main agent provider fast mode (faster replies at a higher price, supported models only)." },
  { key: "pickleAgent.model", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Default model pattern for new Pickles." },
  { key: "pickleAgent.thinkingLevel", type: "enum", choices: ["automatic", ...thinkingLevels], writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Default thinking level for new Pickles." },
  { key: "pickleAgent.autoName", type: "bool", writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Whether Picky names a new Pickle from its first message." },
  { key: "pickleAgent.autoNameModel", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Model that names Pickles (provider/id). Empty follows the fast Task model." },
  { key: "pickleAgent.autoRoute", type: "bool", writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Whether Picky decides how a message sent to a working Pickle is delivered: as a steer, after the current work, or by stopping the work." },
  { key: "pickleAgent.autoRouteModel", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Model that decides how a message sent to a working Pickle is delivered (provider/id). Empty follows the fast Task model." },
  { key: "pickleAgent.defaultCwd", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Folder a new Pickle starts in when nothing else picks one. An absolute path to an existing folder." },
  // Defaults only: a Pickle that already exists keeps its own two channels (`picky pickle-notify`).
  { key: "notifications.newPicklesNotifyMainOnCompletion", type: "bool", writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Whether new Pickles report completion to the main agent." },
  { key: "notifications.newPicklesNotifyMacOSOnCompletion", type: "bool", writable: true, mainAgentAllowed: true, supportsToggle: true, restartRequired: false, description: "Whether new Pickles send a macOS completion notification." },
  { key: "memory.cleanupModel", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Model memory cleanup runs with (provider/id). Empty follows the fast Task model." },
  { key: "meetingNotes.model", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Model that writes meeting notes (provider/id). Empty follows the fast Task model." },
  { key: "virtualMeeting.model", type: "string", writable: true, mainAgentAllowed: true, supportsToggle: false, restartRequired: false, description: "Model a virtual meeting talks with (provider/id). Empty follows the fast Task model." },
];

/**
 * What a value needs beyond its type before it is stored. Resolves to the reason it cannot be used, or undefined.
 * The default Pickle folder is the one such key: the Hub picks it with a folder dialog, and a typed path has no such check.
 */
export async function coreSettingValueProblem(key: CoreSettingKey, value: unknown): Promise<string | undefined> {
  if (key === "pickleAgent.defaultCwd" && typeof value === "string") return workingDirectoryProblem(value.trim());
  return undefined;
}

/** A core key `picky settings` reads and writes through the daemon. Other core keys stay out of the CLI. */
export function isCliCoreSettingKey(key: string): key is CoreSettingKey {
  return CORE_SETTING_CLI_ENTRIES.some((entry) => entry.key === key);
}

function entry(key: CoreSettingKey): CoreSettingCliEntry {
  const found = CORE_SETTING_CLI_ENTRIES.find((candidate) => candidate.key === key);
  if (!found) throw new SettingsControlError("SETTINGS_KEY_UNKNOWN", `Unknown Picky setting key: ${key}`);
  return found;
}

export function coreSettingMetadata(key: CoreSettingKey, settings: CoreSettingsValues): Record<string, unknown> {
  const { choices, ...rest } = entry(key);
  return { ...rest, currentValue: settings[key], ...(choices ? { choices: [...choices] } : {}) };
}

export interface CoreSettingSetInput {
  key: CoreSettingKey;
  value: unknown;
  toggle?: boolean;
  displayId?: string;
  caller?: "mainAgent";
}

/** Validates a `picky settings-set` request and returns the patch to store, in the Mac app's order of checks. */
export function coreSettingPatch(input: CoreSettingSetInput, settings: CoreSettingsValues): { patch: CoreSettingsPatch; value: CoreSettingsValues[CoreSettingKey] } {
  const target = entry(input.key);
  if (!target.writable) throw new SettingsControlError("SETTINGS_KEY_NOT_WRITABLE", `Picky setting is read-only: ${target.key}`);
  // `caller` comes from a best-effort CLI environment marker: policy context, not authorization.
  if (input.caller === "mainAgent" && !target.mainAgentAllowed) {
    throw new SettingsControlError("SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT", `Picky setting is not available to the main agent: ${target.key}`);
  }
  if (input.displayId !== undefined) {
    throw new SettingsControlError("SETTINGS_INVALID_DISPLAY_ID", "hud.dockVisible display IDs must be unsigned integers.");
  }
  if (input.toggle && !target.supportsToggle) {
    throw new SettingsControlError("SETTINGS_TOGGLE_NOT_SUPPORTED", `Picky setting does not support toggle: ${target.key}`);
  }
  const value = nextValue(target, input, settings);
  return { patch: { [target.key]: value } as CoreSettingsPatch, value };
}

function nextValue(target: CoreSettingCliEntry, input: CoreSettingSetInput, settings: CoreSettingsValues): CoreSettingsValues[CoreSettingKey] {
  if (target.type === "bool") {
    if (input.toggle) return !settings[target.key];
    if (typeof input.value !== "boolean") throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Picky setting requires a boolean: ${target.key}`);
    return input.value;
  }
  if (typeof input.value !== "string") throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Picky setting requires a string: ${target.key}`);
  if (target.type === "enum" && !target.choices?.includes(input.value)) {
    throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Unsupported value for ${target.key}: ${input.value}`);
  }
  return input.value as CoreSettingsValues[CoreSettingKey];
}
