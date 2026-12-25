/**
 * Every setting as the Mac's settings screen shows it: those the Host keeps in `settings.json` (`appSettingsSnapshot`) and those the
 * primary daemon owns (`coreSettingsSnapshot`), in one record. The Host checks and saves each change; nothing is decided here.
 */
import { LITERAL_DEFAULTS, type AppSettings } from "@src/features/app-settings/catalog.generated";
import type { AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import { mainAgentDisplayName } from "@src/domain/main-agent-name";
import { systemPreferredLanguages } from "@src/platform/system-language";
import { defaultCoreSettings } from "@src/features/core-settings/defaults";
import { knownCoreValues } from "./core-values";
import { HeldSettings, type SettingsOwner } from "./held-settings";
import type { HostFrame } from "./host/host-client";
import type { SettingChange, SettingsState } from "./page/protocol";
import { RestartRequirement } from "./restart-requirement";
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

/** More than a user can have waiting at once; each is told once, so older ones only take room. */
const MAX_REFUSED = 20;

export class Settings {
  private core: SettingsState["core"] = null;
  private app: SettingsState["app"] = null;
  /** On this connection. */
  private newest: Record<SettingsOwner, number> = { core: -1, app: -1 };
  /** Changes made while the Host was away. */
  readonly held = new HeldSettings();
  /** Changes the Host did not answer yet. */
  private readonly saving = new Set<Promise<unknown>>();
  /** Pages load them from here. */
  readonly themeImages = new ThemeImages();

  private refused: NonNullable<SettingsState["refused"]> = [];
  private readonly restart: RestartRequirement;
  private hostRunId?: string;

  constructor(private readonly systemLanguages: () => readonly string[] = systemPreferredLanguages, private readonly supportDir = "", environment: NodeJS.ProcessEnv = process.env) {
    this.restart = new RestartRequirement(environment);
  }

  /** Nobody waits for an answer to a change that was kept, so the pages say it. */
  heldRefused(change: SettingChange, { code, message }: { code: string; message: string }): void {
    this.refused = [...this.refused, { id: (this.refused.at(-1)?.id ?? 0) + 1, code, message, ...("value" in change ? { value: change.value } : {}) }].slice(-MAX_REFUSED);
  }

  connected(hostRunId: string | undefined): void {
    this.hostRunId = hostRunId;
  }

  state(): SettingsState {
    const core = this.core && { ...this.core, values: this.held.apply("core", this.core.values) };
    const app = this.app && { ...this.app, values: this.held.apply("app", this.app.values) };
    return { core, app, values: { ...app?.values, ...core?.values }, themeImages: this.themeImages.state(), ...(app && this.restart.isRequired(app.values as AppSettings) ? { requiresRestart: true } : {}), ...(this.refused.length > 0 ? { refused: this.refused } : {}) };
  }

  /** Takes a settings frame; returns false for any other. */
  receive(frame: HostFrame): boolean {
    if (frame.type === "coreSettingsSnapshot") {
      if (this.isOlder("core", frame.revision)) return true;
      this.core = { revision: frame.revision as number, values: knownCoreValues(frame.settings as Record<string, unknown>, this.core?.values ?? defaultCoreSettings(this.supportDir)), unsetKeys: frame.unsetKeys as string[] };
      return true;
    }
    if (frame.type !== "appSettingsSnapshot") return false;
    if (this.isOlder("app", frame.revision)) return true;
    const { revision, file, settings, secrets } = frame as HostFrame & AppSettingsSnapshotEvent;
    this.app = { revision, file, values: settings, secrets };
    this.restart.hostSaid(settings, this.hostRunId);
    this.themeImages.follow(settings.uiTheme);
    return true;
  }

  /** The next connection may be to another run of the Host, which counts from its own start. */
  disconnected(): void {
    this.newest = { core: -1, app: -1 };
  }

  private isOlder(owner: SettingsOwner, revision: unknown): boolean {
    if (typeof revision !== "number") return false;
    if (revision < this.newest[owner]) return true;
    this.newest[owner] = revision;
    return false;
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
    return (this.app ? this.held.apply("app", this.app.values) : UNTIL_KNOWN) as AppSettings;
  }

  /** The user's choice, else the first language of the system that Picky speaks (`hostTextLanguage`). */
  get language(): Language {
    const { appLanguage } = this.values;
    if (appLanguage === "ko" || appLanguage === "en") return appLanguage;
    const spoken = this.systemLanguages().map((language) => language.toLowerCase().split(/[-_]/)[0]).find((code) => code === "ko" || code === "en");
    return spoken === "ko" ? "ko" : "en";
  }

  get agentName(): string {
    return mainAgentDisplayName(this.held.apply("core", this.core?.values ?? {})["mainAgent.displayName"]);
  }
}
