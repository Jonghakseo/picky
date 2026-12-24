import { SettingsControlError } from "../settings/settings-control-broker.js";
import { APP_SETTING_CLI_ENTRIES, type AppSettingCliEntry, type AppSettings } from "./catalog.generated.js";
import type { AppSettingChange } from "./change-rules.js";

/**
 * `picky settings` for the keys the Mac app answers through `PickySettingsCLIExposure`, answered here when the Host owns the settings
 * file: the same access rules, error codes, order of checks, and results. The entries themselves are generated.
 */
export interface AppSettingSetInput {
  key: string;
  value: unknown;
  toggle?: boolean;
  displayId?: string;
  caller?: "mainAgent";
}

const THEME_KEY = "ui.theme";
const STANDARD_LOOK_WORDS: ReadonlySet<string> = new Set(["default", "reset", "none"]);

export function appSettingCliEntry(key: string): AppSettingCliEntry {
  const entry = APP_SETTING_CLI_ENTRIES.find((candidate) => candidate.key === key);
  if (!entry) throw new SettingsControlError("SETTINGS_KEY_UNKNOWN", `Unknown Picky setting key: ${key}`);
  return entry;
}

/** The value a key reads as. `displayId`: what that display shows, which only `hud.dockVisible` has. */
export function appSettingCliValue(key: string, settings: AppSettings, displayId?: string): unknown {
  switch (appSettingCliEntry(key).key) {
    case "hud.dockVisible": return (displayId === undefined ? undefined : settings.hudDockVisibilityByDisplayID[displayId]) ?? settings.hudDockVisible;
    case "hud.dockSizePreset": return settings.hudDockSizePreset;
    case "cursor.visible": return settings.cursor.showPiCursor;
    case "appearance": return settings.appearance;
    case THEME_KEY: return settings.uiTheme;
    case "voice.ttsEnabled": return settings.ttsEnabled;
    case "voice.ttsSkipWhileMuted": return settings.ttsSkipWhileMuted;
    case "notifications.notifyOnFailed": return settings.notifications.notifyOnFailed;
    case "notifications.notifyOnWaitingForInput": return settings.notifications.notifyOnWaitingForInput;
    case "language": return settings.appLanguage;
    case "screenContext.scope": return settings.screenContextScope;
    case "screenContext.screenshotQuality": return settings.screenshotQuality;
    case "screenContext.attachScreenshotsOnlyWhenInked": return settings.attachScreenshotsOnlyWhenInked;
    case "text.size": return String(Math.round(settings.fontScales.app * 100));
    default: throw new SettingsControlError("SETTINGS_KEY_UNKNOWN", `Unknown Picky setting key: ${key}`);
  }
}

export function appSettingCliMetadata(settings: AppSettings): Record<string, unknown>[] {
  return APP_SETTING_CLI_ENTRIES.map(({ choices, ...entry }) => ({ ...entry, currentValue: appSettingCliValue(entry.key, settings), ...(choices ? { choices: [...choices] } : {}) }));
}

/** What a set may be refused for before the settings are read. */
export function checkAppSettingAccess(input: AppSettingSetInput): AppSettingCliEntry {
  const entry = appSettingCliEntry(input.key);
  if (!entry.writable) throw new SettingsControlError("SETTINGS_KEY_NOT_WRITABLE", `Picky setting is read-only: ${entry.key}`);
  // `caller` comes from a best-effort CLI environment marker: policy context, not authorization.
  if (input.caller === "mainAgent" && !entry.mainAgentAllowed) {
    throw new SettingsControlError("SETTINGS_KEY_NOT_ALLOWED_FOR_MAIN_AGENT", `Picky setting is not available to the main agent: ${entry.key}`);
  }
  if (input.displayId !== undefined && (entry.key !== "hud.dockVisible" || !isDisplayId(input.displayId))) {
    throw new SettingsControlError("SETTINGS_INVALID_DISPLAY_ID", "hud.dockVisible display IDs must be unsigned integers.");
  }
  if (input.toggle && !entry.supportsToggle) throw new SettingsControlError("SETTINGS_TOGGLE_NOT_SUPPORTED", `Picky setting does not support toggle: ${entry.key}`);
  return entry;
}

/** `UInt32`, as the Mac's display ids are. */
function isDisplayId(text: string): boolean {
  return /^\d+$/.test(text) && Number(text) <= 0xffff_ffff;
}

/** The edits a set makes to `settings`. */
export function appSettingCliChanges(input: AppSettingSetInput, settings: AppSettings): AppSettingChange[] {
  const entry = checkAppSettingAccess(input);
  if (entry.key === THEME_KEY) return [{ path: ["uiTheme"], value: themeValue(input.value) }];
  const value = nextValue(entry, input, settings);
  switch (entry.key) {
    case "hud.dockVisible": return dockVisibilityChanges(value, input.displayId, settings);
    case "hud.dockSizePreset": return [{ path: ["hudDockSizePreset"], value }];
    case "cursor.visible": return [{ path: ["cursor", "showPiCursor"], value }];
    case "appearance": return [{ path: ["appearance"], value }];
    case "voice.ttsEnabled": return [{ path: ["ttsEnabled"], value }];
    case "voice.ttsSkipWhileMuted": return [{ path: ["ttsSkipWhileMuted"], value }];
    case "notifications.notifyOnFailed": return [{ path: ["notifications", "notifyOnFailed"], value }];
    case "notifications.notifyOnWaitingForInput": return [{ path: ["notifications", "notifyOnWaitingForInput"], value }];
    case "language": return [{ path: ["appLanguage"], value }];
    case "screenContext.scope": return [{ path: ["screenContextScope"], value }];
    case "screenContext.screenshotQuality": return [{ path: ["screenshotQuality"], value }];
    case "screenContext.attachScreenshotsOnlyWhenInked": return [{ path: ["attachScreenshotsOnlyWhenInked"], value }];
    case "text.size": return [{ path: ["fontScales", "app"], value: Number(value) / 100 }];
    default: throw new SettingsControlError("SETTINGS_KEY_UNKNOWN", `Unknown Picky setting key: ${entry.key}`);
  }
}

/** For every display: each display's own choice goes. For one: a choice equal to the common one is no choice. */
function dockVisibilityChanges(value: unknown, displayId: string | undefined, settings: AppSettings): AppSettingChange[] {
  if (displayId === undefined) return [{ path: ["hudDockVisible"], value }, { path: ["hudDockVisibilityByDisplayID"], value: {} }];
  const target = ["hudDockVisibilityByDisplayID", displayId];
  return [value === settings.hudDockVisible ? { path: target, remove: true } : { path: target, value }];
}

function nextValue(entry: AppSettingCliEntry, input: AppSettingSetInput, settings: AppSettings): boolean | string {
  if (entry.type === "bool") {
    if (input.toggle) return !appSettingCliValue(entry.key, settings, input.displayId);
    if (typeof input.value !== "boolean") throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Picky setting requires a boolean: ${entry.key}`);
    return input.value;
  }
  // The appearance is the one choice with two values, so it can be toggled.
  if (input.toggle) return settings.appearance === "dark" ? "light" : "dark";
  if (typeof input.value !== "string") throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Picky setting requires a string: ${entry.key}`);
  if (!entry.choices?.includes(input.value)) throw new SettingsControlError("SETTINGS_VALUE_INVALID", `Unsupported value for ${entry.key}: ${input.value}`);
  return input.value;
}

/**
 * Only Picky's own look can be set. The Mac app checks a theme's contrast and makes its own copies of the images before it saves one
 * (`PickyThemeValidator`, `PickyThemeImageLibrary`); until those checks exist here, saving a theme would skip them.
 */
function themeValue(value: unknown): null {
  if (value === null || (typeof value === "string" && STANDARD_LOOK_WORDS.has(value.toLowerCase()))) return null;
  if (typeof value === "object") throw new SettingsControlError("UI_THEME_UNAVAILABLE", "The theme was not applied.\nThis Picky cannot check a theme yet. \"default\" returns to Picky's own look.");
  throw new SettingsControlError("UI_THEME_INVALID", "ui.theme takes a theme object, or \"default\" for Picky's own look.");
}
