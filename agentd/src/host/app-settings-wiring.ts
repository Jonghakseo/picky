import { AppSettingsService } from "../features/app-settings/app-settings-service.js";
import { AppSettingsStore } from "../features/app-settings/app-settings-store.js";
import { CORE_SETTING_CLI_ENTRIES, coreSettingMetadata } from "../features/core-settings/cli-exposure.js";
import { CoreSettingsValuesSchema } from "../features/core-settings/schema.js";
import { ThemeImageLibrary } from "../features/ui-theme/image-library.js";
import type { LogField } from "../local-log.js";
import { macAppOwnsSettings } from "../platform/mac-app-settings.js";
import { systemPreferredLanguages } from "../platform/system-language.js";
import { appSettingsPath } from "./background-environment.js";

/**
 * Set to `host` by the launcher of a client that has no Mac app (Windows): this Host is then the one writer of
 * `<app support>/Settings/settings.json`. The Mac app never sets it, and nothing else turns the service on.
 */
export const HOST_APP_SETTINGS_ENV = "PICKY_HOST_APP_SETTINGS";

export interface HostAppSettingsInput {
  env: NodeJS.ProcessEnv;
  appSupportDir: string;
  /** The primary daemon's core settings, for `picky settings-list`. */
  readCoreSettings: () => Promise<Record<string, unknown> | undefined>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  /** For tests. */
  macAppOwns?: (appSupportDir: string) => boolean;
}

/** The settings service, or nothing when this Host was not asked to own the settings, or the folder is the Mac app's. */
export function createHostAppSettings(input: HostAppSettingsInput): AppSettingsService | undefined {
  if (input.env[HOST_APP_SETTINGS_ENV]?.trim() !== "host") return undefined;
  if ((input.macAppOwns ?? macAppOwnsSettings)(input.appSupportDir)) {
    input.log?.("app settings service refused: the Mac app owns this support folder");
    return undefined;
  }
  const log = input.log ? { log: input.log } : {};
  return new AppSettingsService({
    store: new AppSettingsStore({
      file: appSettingsPath(input.appSupportDir),
      context: { appSupportDir: input.appSupportDir, systemLanguages: systemPreferredLanguages },
      ...log,
    }),
    themeImages: new ThemeImageLibrary(input.appSupportDir),
    effects: { env: input.env },
    coreEntries: async () => {
      const core = CoreSettingsValuesSchema.safeParse(await input.readCoreSettings());
      return core.success ? CORE_SETTING_CLI_ENTRIES.map((entry) => coreSettingMetadata(entry.key, core.data)) : [];
    },
    ...log,
  });
}
