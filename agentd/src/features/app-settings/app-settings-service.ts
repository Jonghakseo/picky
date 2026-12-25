import type { LogField } from "../../local-log.js";
import { sortPickySettingsEntries } from "../settings/handlers.js";
import { SettingsControlError } from "../settings/settings-control-broker.js";
import type { AppSettingsSnapshot, AppSettingsStore } from "./app-settings-store.js";
import { AppSettingsError, applyAppSettingChanges, type AppSettingChange, type AppSettingsErrorCode, type ChangeEffects } from "./change-rules.js";
import { appSettingCliChanges, appSettingCliMetadata, appSettingCliValue, checkAppSettingAccess, THEME_KEY, type AppSettingSetInput } from "./cli-exposure.js";
import { themeLists, themeReportAnswer } from "../ui-theme/answers.js";
import { storableTheme } from "../ui-theme/apply-theme.js";
import type { ThemeImageLibrary } from "../ui-theme/image-library.js";
import { rememberSecrets } from "./remembered-secrets.js";
import { openStoredSecret, readAppSecret, readSecretStatuses, writeAppSecret, type OpenAppSecret, type SecretStatuses, type SpeechSecretAccount } from "./secret-status.js";

export interface AppSettingsState extends AppSettingsSnapshot {
  readonly secrets: SecretStatuses;
}

/** One session connection that registered `appSettings`: what the service sends it. */
export interface AppSettingsClient {
  /** `commandId` is set on the copy that answers that client's own command. */
  sendAppSettingsSnapshot(state: AppSettingsState, commandId?: string): void;
  ackAppSettingsCommand(commandId: string): void;
  failAppSettingsCommand(commandId: string, code: AppSettingsErrorCode, message: string): void;
}

export type AppSettingsRequest = { id: string; type: "getAppSettings" } | { id: string; type: "changeAppSettings"; changes: readonly AppSettingChange[] };

export interface AppSettingsServiceOptions {
  store: AppSettingsStore;
  /** Picky's copies of a theme's images. */
  themeImages: ThemeImageLibrary;
  readSecrets?: () => Promise<SecretStatuses>;
  /** Where the speech services' API keys are. */
  openSecret?: OpenAppSecret;
  /** The disk and the system the path settings are checked against. */
  effects?: ChangeEffects;
  /** The `picky settings` entries of the primary daemon's core settings, listed together with these. */
  coreEntries?: () => Promise<Record<string, unknown>[]>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/**
 * The owner of the settings the Mac app keeps on macOS, for a Host whose client has no Mac app: applies the changes of its clients and of
 * `picky settings`, saves each before anybody is told, and publishes it to every client that registered `appSettings`.
 *
 * Commands run one at a time, each published before the next starts, so no client sees revisions out of order.
 */
export class AppSettingsService {
  readonly ready: Promise<void>;
  private readonly clients = new Set<AppSettingsClient>();
  private secrets!: SecretStatuses;
  private published = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly openStored = rememberSecrets(openStoredSecret);
  private readonly openSecret: OpenAppSecret;

  constructor(private readonly options: AppSettingsServiceOptions) {
    this.openSecret = options.openSecret ? rememberSecrets(options.openSecret) : this.openStored;
    this.ready = Promise.all([options.store.ready, this.readSecrets()]).then(() => { this.published = options.store.snapshot().revision; });
  }

  /** Starts sending to a client, beginning with the current snapshot. Attaching twice sends nothing more. */
  attach(client: AppSettingsClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    client.sendAppSettingsSnapshot(this.state());
  }

  detach(client: AppSettingsClient): void {
    this.clients.delete(client);
  }

  /** Runs one command, then answers: the snapshot that carries its id, then its ack; or an error carrying its id. */
  handle(client: AppSettingsClient, command: AppSettingsRequest): Promise<void> {
    return this.serialize(async () => {
      try {
        if (command.type === "getAppSettings") await this.readSecrets();
        else await this.save(() => command.changes);
      } catch (error) {
        const failure = error instanceof AppSettingsError ? error : new AppSettingsError("appSettingsWriteFailed", "The settings could not be saved.");
        this.publish();
        client.failAppSettingsCommand(command.id, failure.code, failure.message);
        return;
      }
      this.publish({ client, commandId: command.id });
      client.ackAppSettingsCommand(command.id);
      if (command.type === "changeAppSettings" && command.changes.some(({ path: [key] }) => key === "uiTheme")) await this.dropUnusedImages();
    });
  }

  /**
   * A speech service's key, for the one caller: no snapshot, no other client, and no log has it. After any write that was asked for first.
   * Whether the caller may have it is the relay's to decide.
   */
  readSecret(account: SpeechSecretAccount): Promise<string | undefined> {
    return this.serialize(() => readAppSecret(this.openSecret, account));
  }

  /** Stores a key, or deletes it when the value is blank, then tells every client whether it is set. */
  writeSecret(client: AppSettingsClient, { id, account, value }: { id: string; account: SpeechSecretAccount; value: string }): Promise<void> {
    return this.serialize(async () => {
      let isStored = true;
      let status: SecretStatuses[SpeechSecretAccount];
      try {
        status = await writeAppSecret(this.openSecret, account, value);
      } catch {
        isStored = false;
        // Which one, never its value or the store's words about it.
        this.options.log?.("app secret not stored", { account });
        // The old key may be there or gone.
        status = await readAppSecret(this.openSecret, account).then((left) => (left ? "set" : "notSet"), () => "unavailable" as const);
      }
      this.secrets = { ...this.secrets, [account]: status };
      const state = this.state();
      this.published = state.revision;
      for (const each of [...this.clients]) each.sendAppSettingsSnapshot(state, each === client && isStored ? id : undefined);
      if (isStored) client.ackAppSettingsCommand(id);
      // The store's own words stay here: they are about the value.
      else client.failAppSettingsCommand(id, "appSecretUnavailable", "The key could not be saved.");
    });
  }

  /** Whoever stored or deleted an API key calls this, so every client learns whether one is set. */
  refreshSecrets(): Promise<void> {
    return this.serialize(async () => {
      await this.readSecrets();
      for (const client of [...this.clients]) client.sendAppSettingsSnapshot(this.state());
    });
  }

  // MARK: `picky settings`. Results and errors are the ones the Mac app gives (`PickySettingsControlHandler`).

  async cliList(): Promise<Record<string, unknown>> {
    await this.ready;
    const core = await this.options.coreEntries?.().catch(() => []) ?? [];
    return { entries: sortPickySettingsEntries([...appSettingCliMetadata(this.options.store.snapshot().settings), ...core]) };
  }

  async cliGet(key: string): Promise<Record<string, unknown>> {
    await this.ready;
    const { settings } = this.options.store.snapshot();
    // With the names a theme may set: all `picky ui-theme-*` needs in one answer.
    return { key, value: appSettingCliValue(key, settings), ...(key === THEME_KEY ? themeLists(settings.uiTheme) : {}) };
  }

  cliSet(input: AppSettingSetInput): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const entry = checkAppSettingAccess(input);
      const isTheme = entry.key === THEME_KEY;
      const checked = isTheme ? { ...input, value: await storableTheme(input.value, this.options.themeImages) } : input;
      let saved: AppSettingsSnapshot;
      try {
        saved = await this.save((settings) => appSettingCliChanges(checked, settings), isTheme);
      } catch (error) {
        if (error instanceof AppSettingsError) throw new SettingsControlError(error.code === "appSettingsInvalidValue" ? "SETTINGS_VALUE_INVALID" : "SETTINGS_NOT_SAVED", error.message);
        throw error;
      } finally {
        // Saved first, then shown: a theme on screen that the next start does not have would mislead.
        this.publish();
        if (isTheme) await this.dropUnusedImages();
      }
      return { key: input.key, value: appSettingCliValue(input.key, saved.settings, input.displayId), persisted: true, applied: true, restartRequired: entry.restartRequired, revision: saved.revision, ...(isTheme ? { theme: themeReportAnswer(saved.settings.uiTheme) } : {}) };
    });
  }

  private save(changesFor: (settings: AppSettingsSnapshot["settings"]) => readonly AppSettingChange[], isThemeChecked = false): Promise<AppSettingsSnapshot> {
    return this.options.store.update((settings) => applyAppSettingChanges(settings, changesFor(settings), { ...this.options.effects, isThemeChecked }));
  }

  private async dropUnusedImages(): Promise<void> {
    const { file, settings } = this.options.store.snapshot();
    // A damaged file may name images that are wanted once it is repaired.
    if (file !== "unreadable") await this.options.themeImages.removeUnreferenced(settings.uiTheme);
  }

  private state(): AppSettingsState {
    return { ...this.options.store.snapshot(), secrets: this.secrets };
  }

  private async readSecrets(): Promise<void> {
    this.secrets = await (this.options.readSecrets?.() ?? readSecretStatuses((account) => this.openStored(account).read()));
  }

  /** Everyone attached gets a snapshot newer than the last they were given; the client that asked always gets its own copy. */
  private publish(origin?: { client: AppSettingsClient; commandId: string }): void {
    const state = this.state();
    const newer = state.revision > this.published;
    this.published = state.revision;
    for (const client of [...this.clients]) {
      if (client === origin?.client) client.sendAppSettingsSnapshot(state, origin.commandId);
      else if (newer) client.sendAppSettingsSnapshot(state);
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(() => this.ready).then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
