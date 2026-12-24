import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { LogField } from "../../local-log.js";
import { writeFileAtomic } from "../../platform/atomic-file.js";
import { LEGACY_SECRET_SETTINGS_KEYS, type AppSettings } from "./catalog.generated.js";
import { AppSettingsError } from "./change-rules.js";
import { APP_SETTING_KEYS, LEGACY_KEYS, readAppSettings, type AppSettingsContext, type RawSettings } from "./read-settings.js";
import { readNewPickleNotifications } from "./shapes.js";

/**
 * `fresh`: there is no file, so nobody has saved a setting here yet. `unreadable`: there is one that is not settings JSON, or that cannot
 * be opened; the settings read as a fresh install's and nothing is saved until it can be read again.
 */
export type AppSettingsFileState = "fresh" | "saved" | "unreadable";

export interface AppSettingsSnapshot {
  /** Grows by one on every change while this Host runs. The file has no place for it: its format is the Mac app's. */
  readonly revision: number;
  readonly file: AppSettingsFileState;
  readonly settings: AppSettings;
}

export interface AppSettingsStoreOptions {
  /** `<app support>/Settings/settings.json`. */
  file: string;
  context: AppSettingsContext;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const BUSY_FILE_ERRORS: ReadonlySet<string | undefined> = new Set(["EPERM", "EACCES", "EBUSY"]);
const BUSY_RETRY_DELAYS_MS: readonly number[] = [20, 50, 100, 200];

type FileContent = { state: "fresh"; raw: undefined } | { state: "saved"; raw: RawSettings } | { state: "unreadable" };

/**
 * The Mac app's settings file, kept by the Host for a client that has no Mac app (docs/multi-platform-plan.md section 10). Only the Host
 * constructs it, and only when `appSettingsOwnership` allows it, so the file has one writer.
 *
 * The file stays one the Mac app and the Host's own readers understand: same keys, same values, keys sorted. A save writes every
 * setting this service offers, as Swift does, and leaves the rest of the file alone: keys of other owners, keys this build does not know,
 * and values it cannot read (until that setting is changed). A file that cannot be read as a whole is never written over (parity row P20-094).
 *
 * Each change starts from the file as it is now, so an edit made by hand is not lost. Changes run one at a time, in arrival order.
 */
export class AppSettingsStore {
  readonly ready: Promise<void>;
  private current: AppSettingsSnapshot;
  private queue: Promise<unknown> = Promise.resolve();
  private reported = "";

  constructor(private readonly options: AppSettingsStoreOptions) {
    this.current = { revision: 0, file: "fresh", settings: readAppSettings(undefined, options.context).settings };
    this.ready = this.load();
  }

  snapshot(): AppSettingsSnapshot {
    return { ...this.current, settings: structuredClone(this.current.settings) };
  }

  /** Saves what `change` makes of the settings. A change that leaves them as they were writes nothing and keeps the revision. */
  update(change: (settings: AppSettings) => AppSettings): Promise<AppSettingsSnapshot> {
    const run = this.queue.then(() => this.ready).then(() => this.save(change));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<void> {
    const content = await this.read();
    if (content.state === "unreadable") this.current = { ...this.current, file: "unreadable" };
    else this.current = { ...this.current, file: content.state, settings: this.interpret(content.raw) };
  }

  private async save(change: (settings: AppSettings) => AppSettings): Promise<AppSettingsSnapshot> {
    const content = await this.read();
    if (content.state === "unreadable") {
      this.adopt("unreadable", this.current.settings);
      throw new AppSettingsError("appSettingsUnreadable", "The settings file cannot be read, so nothing was saved over it.");
    }
    const before = this.interpret(content.raw);
    const next = change(structuredClone(before));
    if (isDeepStrictEqual(next, before)) {
      this.adopt(content.state, before);
      return this.snapshot();
    }
    const written = this.fileContent(content.raw, before, next);
    try {
      await this.write(written);
    } catch (error) {
      this.options.log?.("app settings write failed", { error: error instanceof Error ? error.message : String(error) });
      this.adopt(content.state, before);
      throw new AppSettingsError("appSettingsWriteFailed", "The settings could not be saved.");
    }
    this.adopt("saved", this.interpret(written));
    return this.snapshot();
  }

  /** What the file says now, also when somebody else changed it: a new revision only when it differs. */
  private adopt(file: AppSettingsFileState, settings: AppSettings): void {
    if (file === this.current.file && isDeepStrictEqual(settings, this.current.settings)) return;
    this.current = { revision: this.current.revision + 1, file, settings };
  }

  private fileContent(raw: RawSettings | undefined, before: AppSettings, next: AppSettings): RawSettings {
    const content: RawSettings = { ...raw };
    const unreadable = new Set(readAppSettings(raw, this.options.context).unreadable);
    for (const key of APP_SETTING_KEYS) {
      if (unreadable.has(key) && isDeepStrictEqual(next[key], before[key])) continue;
      const value = next[key];
      if (value === null) delete content[key];
      else content[key] = key === "notifications" ? { ...readNewPickleNotifications(raw?.notifications), ...next.notifications } : value;
      for (const legacy of LEGACY_KEYS[key] ?? []) delete content[legacy];
    }
    return content;
  }

  private interpret(raw: RawSettings | undefined): AppSettings {
    const { settings, unreadable } = readAppSettings(raw, this.options.context);
    const secrets = LEGACY_SECRET_SETTINGS_KEYS.filter((key) => typeof raw?.[key] === "string" && (raw[key] as string).trim() !== "");
    const report = JSON.stringify([unreadable, secrets]);
    if (report !== this.reported) {
      this.reported = report;
      if (unreadable.length > 0) this.options.log?.("app settings file has values this build cannot read; they read as the defaults", { keys: unreadable.join(",") });
      // Written by a Mac app older than 0.18.0. Dropping them here would lose the user's keys, so they wait for the secret store.
      if (secrets.length > 0) this.options.log?.("app settings file still holds voice API keys", { keys: secrets.join(",") });
    }
    return settings;
  }

  private async read(): Promise<FileContent> {
    let text: string;
    try {
      text = await this.readText();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { state: "fresh", raw: undefined };
      this.options.log?.("app settings file cannot be opened", { code });
      return { state: "unreadable" };
    }
    try {
      // A byte order mark is what Notepad adds.
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return { state: "saved", raw: parsed as RawSettings };
    } catch {
      // Not JSON.
    }
    this.options.log?.("app settings file is not settings JSON");
    return { state: "unreadable" };
  }

  /** On Windows a virus scanner or a sync tool can hold the file for a moment. */
  private async readText(): Promise<string> {
    for (const ms of BUSY_RETRY_DELAYS_MS) {
      try {
        return await readFile(this.options.file, "utf8");
      } catch (error) {
        if (!BUSY_FILE_ERRORS.has((error as NodeJS.ErrnoException).code)) throw error;
        await delay(ms);
      }
    }
    return readFile(this.options.file, "utf8");
  }

  private async write(content: RawSettings): Promise<void> {
    await mkdir(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.options.file, `${JSON.stringify(sortedKeys(content), null, 2)}\n`, { temporaryPath: `${this.options.file}.${process.pid}-${randomUUID()}.tmp`, mode: 0o600 });
  }
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([key, inner]) => [key, sortedKeys(inner)]));
}
