/**
 * Every setting as the Mac's settings screen shows it: those the Host keeps in `settings.json` (`appSettingsSnapshot`) and those the
 * primary daemon owns (`coreSettingsSnapshot`), in one record. The Host checks and saves each change; nothing is decided here.
 */
import { LITERAL_DEFAULTS, type AppSettings } from "@src/features/app-settings/catalog.generated";
import type { AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import { systemPreferredLanguages } from "@src/platform/system-language";
import type { HostFrame } from "./host/host-client";
import type { SettingsState } from "./page/protocol";

export type Language = "ko" | "en";

/** What the voice and the notices need until the Host sent the settings: a fresh install's, with nothing kept on screen. */
const UNTIL_KNOWN = {
  ...LITERAL_DEFAULTS,
  sttVocabulary: "Picky, Pickle",
  mainAgentCwd: "",
  notifications: { notifyOnFailed: true, notifyOnWaitingForInput: true },
  inbox: { arrivalNotices: true },
  cursor: { showPiCursor: false, enableFollowSpringAnimation: true, enableIdleAnimations: true },
} as AppSettings;
const DEFAULT_AGENT_NAME = "Picky";

export class Settings {
  private core: SettingsState["core"] = null;
  private app: SettingsState["app"] = null;

  constructor(private readonly systemLanguages: () => readonly string[] = systemPreferredLanguages) {}

  state(): SettingsState {
    return { core: this.core, app: this.app, values: { ...this.app?.values, ...this.core?.values } };
  }

  /** Takes a settings frame; returns false for any other. */
  receive(frame: HostFrame): boolean {
    if (frame.type === "coreSettingsSnapshot") {
      this.core = { revision: frame.revision as number, values: frame.settings as Record<string, unknown>, unsetKeys: frame.unsetKeys as string[] };
      return true;
    }
    if (frame.type !== "appSettingsSnapshot") return false;
    const { revision, file, settings, secrets } = frame as HostFrame & AppSettingsSnapshotEvent;
    this.app = { revision, file, values: settings, secrets };
    return true;
  }

  get values(): AppSettings {
    return (this.app?.values ?? UNTIL_KNOWN) as AppSettings;
  }

  /** The user's choice, else the first language of the system that Picky speaks (`hostTextLanguage`). */
  get language(): Language {
    const { appLanguage } = this.values;
    if (appLanguage === "ko" || appLanguage === "en") return appLanguage;
    const spoken = this.systemLanguages().map((language) => language.toLowerCase().split(/[-_]/)[0]).find((code) => code === "ko" || code === "en");
    return spoken === "ko" ? "ko" : "en";
  }

  get agentName(): string {
    const name = this.core?.values["mainAgent.displayName"];
    return typeof name === "string" && name !== "" ? name : DEFAULT_AGENT_NAME;
  }
}
