/** One save of the Settings page: what it sends, and how the page looks until the Host has answered. */
import type { Edits } from "./draft";
import type { AppSettingChange, AppSettings, CoreSettingsPatch, SecretAccount, SettingsFailure } from "./types";

export interface Changes {
  app?: AppSettingChange[];
  core?: CoreSettingsPatch;
}

/** Cards with text of their own. The others save at once and only report. */
export type Section = "mainAgent" | "piRuntime" | "pickle" | "voice" | "overlay" | "shortcuts" | "builtinTools" | "screenCapture" | "dispatch";

/** A draft field is named by where it is saved: a setting, `secret:` and an account, or the one core setting typed as text. */
export const secretField = (account: SecretAccount): string => `secret:${account}`;
export const PICKLE_FOLDER_FIELD = "pickleAgent.defaultCwd";

export function draftChanges(edits: Edits): Changes & { secrets: { field: string; account: SecretAccount; key: string }[] } {
  const app: AppSettingChange[] = [];
  const core: CoreSettingsPatch = {};
  const secrets: { field: string; account: SecretAccount; key: string }[] = [];
  for (const [field, value] of Object.entries(edits)) {
    if (field.startsWith("secret:")) secrets.push({ field, account: field.slice("secret:".length) as SecretAccount, key: value.trim() });
    else if (field === PICKLE_FOLDER_FIELD) core[PICKLE_FOLDER_FIELD] = value;
    else app.push({ path: [field], value });
  }
  return { app, core, secrets };
}

/** The settings as they will be. A switch must not wait for the disk. */
export function withChanges(settings: AppSettings, changes: readonly AppSettingChange[]): AppSettings {
  let next: Record<string, unknown> = settings;
  for (const change of changes) {
    const put = (holder: Record<string, unknown>, [step, ...rest]: readonly string[]): Record<string, unknown> => ({ ...holder, [step!]: rest.length === 0 ? change.value : put((holder[step!] ?? {}) as Record<string, unknown>, rest) });
    next = put(next, change.path);
  }
  return next as AppSettings;
}

const FAILED_FIELD: Partial<Record<SettingsFailure["code"], string>> = {
  appSettingsInvalidMainFolder: "mainAgentCwd", appSettingsInvalidPiFolder: "piCodingAgentDir", appSettingsInvalidPiExecutable: "piBinaryPath", coreSettingsInvalidFolder: PICKLE_FOLDER_FIELD,
};
/** The path a refusal is about, when the Host did not repeat it: what was typed. */
export function failureWithPath(failure: SettingsFailure, sent: Edits): SettingsFailure {
  const path = failure.path ?? sent[FAILED_FIELD[failure.code] ?? ""];
  return path === undefined ? failure : { ...failure, path };
}
