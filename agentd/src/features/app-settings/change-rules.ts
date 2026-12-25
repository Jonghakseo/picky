import { statSync } from "node:fs";
import { homedir } from "node:os";
import { executableNames, isExecutableFile } from "../../platform/find-executable.js";
import { expandHome, pathFor, toNativePath } from "../../platform/paths.js";
import { APP_SETTINGS_CATALOG, AppSettingsSchema, type AppSettingKey, type AppSettings } from "./catalog.generated.js";

export type AppSettingsErrorCode =
  /** Not a setting this service offers. */
  | "appSettingsUnknownKey"
  | "appSettingsInvalidValue"
  /** The Swift store's `PickySettingsValidationError`, one code each so the client can say it in the user's language. */
  | "appSettingsInvalidMainFolder"
  | "appSettingsInvalidPiFolder"
  | "appSettingsInvalidPiExecutable"
  /** The settings file exists and cannot be read. Nothing is saved over it. */
  | "appSettingsUnreadable"
  | "appSettingsWriteFailed"
  /** The secret store did not take or give an API key. */
  | "appSecretUnavailable";

export class AppSettingsError extends Error {
  constructor(readonly code: AppSettingsErrorCode, message: string) {
    super(message);
    this.name = "AppSettingsError";
  }
}

/** One narrow edit: the value at a path (a setting, then a field or a display inside it), or its removal. */
export type AppSettingChange = { path: readonly string[]; value: unknown } | { path: readonly string[]; remove: true };

export interface ChangeEffects {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  isDirectory?: (folder: string) => boolean;
  isExecutable?: (file: string) => boolean;
  /** The theme among the changes has passed Picky's checks and names its own image copies (../ui-theme/). Nobody but the service says so. */
  isThemeChecked?: boolean;
}

/** The speech providers each direction can use (`PickyVoiceProviderSelection.cases(for:)`). */
const TRANSCRIPTION_PROVIDERS: ReadonlySet<string> = new Set(["local", "groq", "openai", "azure", "elevenLabs"]);
const SPEECH_PROVIDERS: ReadonlySet<string> = new Set(["local", "openai", "azure", "elevenLabs", "edge"]);
const DEFAULT_EDGE_VOICE = "ko-KR-SunHiNeural";

function isAppSettingKey(key: string): key is AppSettingKey {
  return Object.hasOwn(AppSettingsSchema.shape, key);
}

/** The settings after `changes`, normalized and checked. Throws `AppSettingsError` and changes nothing when one of them cannot be used. */
export function applyAppSettingChanges(current: AppSettings, changes: readonly AppSettingChange[], effects: ChangeEffects = {}): AppSettings {
  const next = structuredClone(current) as Record<AppSettingKey, unknown>;
  const changed = new Set<AppSettingKey>();
  for (const change of changes) {
    const [key, ...rest] = change.path;
    if (key === undefined || !isAppSettingKey(key)) throw new AppSettingsError("appSettingsUnknownKey", `Not a setting: ${key ?? ""}`);
    if (rest.length === 0) {
      if (!("value" in change)) throw new AppSettingsError("appSettingsInvalidValue", `${key} cannot be removed.`);
      next[key] = change.value;
    } else {
      changeInside(next, key, rest, change);
    }
    changed.add(key);
  }
  if (changed.has("uiTheme") && next.uiTheme !== null && !effects.isThemeChecked) {
    throw new AppSettingsError("appSettingsInvalidValue", "A theme is applied with `picky ui-theme-apply`, which checks its colors and copies its images.");
  }
  for (const key of changed) Object.assign(next, { [key]: usableValue(key, next[key], effects) });
  for (const change of changes) if ("value" in change && change.path.length > 1) requireKept(next, change.path);
  return next as AppSettings;
}

function changeInside(settings: Record<AppSettingKey, unknown>, key: AppSettingKey, rest: readonly string[], change: AppSettingChange): void {
  let container = settings[key];
  for (const [index, step] of rest.entries()) {
    if (typeof container !== "object" || container === null || Array.isArray(container) || step === "__proto__") {
      throw new AppSettingsError("appSettingsInvalidValue", `${[key, ...rest].join(".")} is not a part of ${key}.`);
    }
    const fields = container as Record<string, unknown>;
    if (index < rest.length - 1) {
      // The first entry of a display that has none yet.
      if (!Object.hasOwn(fields, step)) {
        if (!("value" in change)) return;
        fields[step] = {};
      }
      container = fields[step];
    } else if ("value" in change) fields[step] = change.value;
    else delete fields[step];
  }
  // Setting the switch is the user's choice (`PickyBackgroundHostSettings.enabled`).
  if (key === "backgroundHost" && "value" in change) (settings.backgroundHost as Record<string, unknown>).userChose = true;
}

/** A field the setting does not have was dropped by its schema: the client asked for something that would not be saved. */
function requireKept(settings: Record<AppSettingKey, unknown>, steps: readonly string[]): void {
  let value: unknown = settings;
  for (const step of steps) value = typeof value === "object" && value !== null && Object.hasOwn(value, step) ? (value as Record<string, unknown>)[step] : undefined;
  if (value === undefined) throw new AppSettingsError("appSettingsInvalidValue", `${steps.join(".")} is not a setting.`);
}

function usableValue(key: AppSettingKey, value: unknown, effects: ChangeEffects): unknown {
  const parsed = AppSettingsSchema.shape[key].safeParse(value);
  if (!parsed.success) throw new AppSettingsError("appSettingsInvalidValue", `Not a value for ${key}: ${parsed.error.issues[0]?.message ?? "invalid"}.`);
  const usable = parsed.data;
  if (key === "sttProvider" && !TRANSCRIPTION_PROVIDERS.has(usable as string)) throw new AppSettingsError("appSettingsInvalidValue", `${String(usable)} cannot transcribe speech.`);
  if (key === "ttsProvider" && !SPEECH_PROVIDERS.has(usable as string)) throw new AppSettingsError("appSettingsInvalidValue", `${String(usable)} cannot speak.`);
  if (key === "mainAgentCwd" || key === "piBinaryPath" || key === "piCodingAgentDir") return usablePath(key, usable as string, effects);
  if (typeof usable !== "string") return usable;
  const text = APP_SETTINGS_CATALOG[key]?.trimmed ? usable.trim() : usable;
  return key === "edgeTTSVoice" && text === "" ? DEFAULT_EDGE_VOICE : text;
}

/**
 * `normalizedPaths` and `PickySettingsStore.validate` for the paths among these settings. Swift checks every path on every save, so a
 * folder that went away blocks an unrelated switch; here only a path that is being changed is checked.
 */
function usablePath(key: "mainAgentCwd" | "piBinaryPath" | "piCodingAgentDir", value: string, effects: ChangeEffects): string {
  const platform = effects.platform ?? process.platform;
  const env = effects.env ?? process.env;
  const home = effects.homeDir ?? homedir();
  const isDirectory = effects.isDirectory ?? isExistingDirectory;
  const expand = (text: string): string => expandHome(toNativePath(text, platform), home, platform);
  if (key === "mainAgentCwd") {
    const folder = expand(value);
    if (!pathFor(platform).isAbsolute(folder) || !isDirectory(folder)) throw new AppSettingsError("appSettingsInvalidMainFolder", `Not a folder: ${folder}`);
    return folder;
  }
  // Empty: Pi is found automatically.
  const trimmed = value.trim();
  if (trimmed === "") return "";
  const file = pathFor(platform).normalize(expand(trimmed));
  if (key === "piCodingAgentDir") {
    if (!pathFor(platform).isAbsolute(file) || !isDirectory(file)) throw new AppSettingsError("appSettingsInvalidPiFolder", `Not a folder: ${file}`);
    return file;
  }
  // As the Host finds it at launch: on Windows `pi` may stand for `pi.cmd` (`background-environment.ts`).
  const isExecutable = effects.isExecutable ?? ((candidate: string) => isExecutableFile(candidate, { platform, env }));
  if (!pathFor(platform).isAbsolute(file) || !executableNames(file, { platform, env }).some(isExecutable)) {
    throw new AppSettingsError("appSettingsInvalidPiExecutable", `Not a program: ${file}`);
  }
  return file;
}

function isExistingDirectory(folder: string): boolean {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}
