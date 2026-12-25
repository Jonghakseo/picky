/**
 * Every setting as the Mac's settings screen shows it: those the Host keeps in `settings.json` (`appSettingsSnapshot`) and those the
 * primary daemon owns (`coreSettingsSnapshot`), in one record. The Host checks and saves each change; nothing is decided here.
 */
import { LITERAL_DEFAULTS, type AppSettings } from "@src/features/app-settings/catalog.generated";
import type { AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import { mainAgentDisplayName } from "@src/domain/main-agent-name";
import { systemPreferredLanguages } from "@src/platform/system-language";
import type { HostFrame } from "./host/host-client";
import type { SettingsState } from "./page/protocol";
import { ThemeImages } from "./theme-images";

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

export class Settings {
  private core: SettingsState["core"] = null;
  private app: SettingsState["app"] = null;
  /** Changes the Host did not answer yet. */
  private readonly saving = new Set<Promise<unknown>>();
  /** Pages load them from here. */
  readonly themeImages = new ThemeImages();

  constructor(private readonly systemLanguages: () => readonly string[] = systemPreferredLanguages) {}

  state(): SettingsState {
    return { core: this.core, app: this.app, values: { ...this.app?.values, ...this.core?.values }, themeImages: this.themeImages.state() };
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
    this.themeImages.follow(settings.uiTheme);
    return true;
  }

  /** A change on its way to the Host. */
  save<T>(change: Promise<T>): Promise<T> {
    this.saving.add(change);
    const forget = (): void => void this.saving.delete(change);
    change.then(forget, forget);
    return change;
  }

  /** The changes under way were answered, or the time is over. */
  async saved(limitMs: number): Promise<void> {
    if (this.saving.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled(this.saving), new Promise<void>((resolve) => { timer = setTimeout(resolve, limitMs); })]);
    clearTimeout(timer);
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
    return mainAgentDisplayName(this.core?.values["mainAgent.displayName"]);
  }
}
