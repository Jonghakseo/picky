import type { LogField } from "../../local-log.js";
import { sortPickySettingsEntries } from "../settings/handlers.js";
import { SettingsControlError } from "../settings/settings-control-broker.js";
import type { AppSettingsSnapshot, AppSettingsStore } from "./app-settings-store.js";
import { AppSettingsError, applyAppSettingChanges, type AppSettingChange, type AppSettingsErrorCode, type ChangeEffects } from "./change-rules.js";
import { appSettingCliChanges, appSettingCliMetadata, appSettingCliValue, checkAppSettingAccess, type AppSettingSetInput } from "./cli-exposure.js";
import { readSecretStatuses, type SecretStatuses } from "./secret-status.js";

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
  readSecrets?: () => Promise<SecretStatuses>;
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

  constructor(private readonly options: AppSettingsServiceOptions) {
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
    return { key, value: appSettingCliValue(key, this.options.store.snapshot().settings) };
  }

  cliSet(input: AppSettingSetInput): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const entry = checkAppSettingAccess(input);
      let saved: AppSettingsSnapshot;
      try {
        saved = await this.save((settings) => appSettingCliChanges(input, settings));
      } catch (error) {
        if (error instanceof AppSettingsError) throw new SettingsControlError(error.code === "appSettingsInvalidValue" ? "SETTINGS_VALUE_INVALID" : "SETTINGS_NOT_SAVED", error.message);
        throw error;
      } finally {
        this.publish();
      }
      return { key: input.key, value: appSettingCliValue(input.key, saved.settings, input.displayId), persisted: true, applied: true, restartRequired: entry.restartRequired, revision: saved.revision };
    });
  }

  private save(changesFor: (settings: AppSettingsSnapshot["settings"]) => readonly AppSettingChange[]): Promise<AppSettingsSnapshot> {
    return this.options.store.update((settings) => applyAppSettingChanges(settings, changesFor(settings), this.options.effects));
  }

  private state(): AppSettingsState {
    return { ...this.options.store.snapshot(), secrets: this.secrets };
  }

  private async readSecrets(): Promise<void> {
    this.secrets = await (this.options.readSecrets ?? readSecretStatuses)();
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
