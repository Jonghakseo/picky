import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { logAgentd } from "../../local-log.js";
import { CORE_SETTING_KEYS, CoreSettingsPatchSchema, CoreSettingsValuesSchema, type CoreSettingKey, type CoreSettingsPatch, type CoreSettingsValues } from "./schema.js";

const CoreSettingsFileSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  settings: z.record(z.string(), z.unknown()),
});

const KEY_SCHEMAS: Record<string, z.ZodType> = CoreSettingsValuesSchema.shape;

export interface CoreSettingsSnapshot {
  revision: number;
  /** Every key: the value a client set, or the default. */
  settings: CoreSettingsValues;
  /** Keys no client has set yet; they hold the default. */
  unsetKeys: CoreSettingKey[];
}

export interface CoreSettingsSeedResult {
  /** False when every key was already set, so nothing changed. */
  changed: boolean;
  /** Unset keys whose handed-over value was missing or invalid; they keep the default. */
  defaulted: CoreSettingKey[];
}

/**
 * The primary daemon's core settings file, `<app support>/Core/settings.json`
 * (docs/multi-platform-plan.md section 5.3). Only the primary daemon constructs
 * it, so there is one writer. Writes go through a temporary file and a rename,
 * so a crash never leaves half a file, and run one at a time.
 *
 * Every key always has a value: the one a client set, or the daemon's default.
 * The file holds only the keys that were set, so a key without a value in it
 * is unset. The Mac app hands over its older copy (`seed`) once, and that fills
 * only unset keys; a value the CLI set before the hand-over wins.
 *
 * The file is read key by key. A value this build cannot read, or a key it does
 * not know (a newer build wrote it), is dropped and the rest is kept, so adding
 * a key in a later release never discards values the daemon already holds.
 * Only a file that is not valid JSON is set aside.
 */
export class CoreSettingsStore {
  readonly ready: Promise<void>;
  private revision = 0;
  /** The keys a client set. */
  private set: CoreSettingsPatch = {};
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly defaults: CoreSettingsValues,
    private readonly now: () => number = Date.now,
  ) {
    this.ready = this.load();
  }

  snapshot(): CoreSettingsSnapshot {
    return {
      revision: this.revision,
      settings: structuredClone({ ...this.defaults, ...this.set }) as CoreSettingsValues,
      unsetKeys: CORE_SETTING_KEYS.filter((key) => !Object.hasOwn(this.set, key)),
    };
  }

  /**
   * Fills every unset key from a client's older copy of these settings, or with
   * its default when that copy has no usable value. Keys already set keep their
   * value. After a hand-over every key is set.
   */
  seed(values: Record<string, unknown>): Promise<CoreSettingsSeedResult> {
    return this.enqueue(async () => {
      const unset = this.snapshot().unsetKeys;
      if (unset.length === 0) return { changed: false, defaulted: [] };
      const next: CoreSettingsPatch = { ...this.set };
      const defaulted: CoreSettingKey[] = [];
      for (const key of unset) {
        const parsed = Object.hasOwn(values, key) ? KEY_SCHEMAS[key]!.safeParse(values[key]) : undefined;
        if (parsed?.success) {
          Object.assign(next, { [key]: parsed.data });
        } else {
          Object.assign(next, { [key]: this.defaults[key] });
          defaulted.push(key);
        }
      }
      await this.persist(this.revision + 1, next);
      return { changed: true, defaulted };
    });
  }

  /**
   * Sets the keys in `patch`; the last write wins. Setting a key to its default
   * still sets it, so a later hand-over leaves it alone. A patch that changes
   * nothing keeps the revision.
   */
  update(patch: CoreSettingsPatch): Promise<CoreSettingsSnapshot> {
    return this.enqueue(async () => {
      const changes = Object.entries(CoreSettingsPatchSchema.parse(patch)).filter(([, value]) => value !== undefined);
      const changed = changes.some(([key, value]) => !Object.hasOwn(this.set, key) || !isDeepStrictEqual((this.set as Record<string, unknown>)[key], value));
      if (changed) await this.persist(this.revision + 1, { ...this.set, ...Object.fromEntries(changes) });
      return this.snapshot();
    });
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("core settings file unreadable; starting from the defaults", { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    let parsed: z.infer<typeof CoreSettingsFileSchema>;
    try {
      parsed = CoreSettingsFileSchema.parse(JSON.parse(raw));
    } catch (error) {
      const aside = `${this.file}.invalid-${this.now()}`;
      await renameWithRetry(this.file, aside).catch(() => undefined);
      logAgentd("core settings file failed validation; set aside", { aside, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.revision = parsed.revision;
    const dropped: string[] = [];
    for (const [key, value] of Object.entries(parsed.settings)) {
      const result = Object.hasOwn(KEY_SCHEMAS, key) ? KEY_SCHEMAS[key]!.safeParse(value) : undefined;
      if (result?.success) Object.assign(this.set, { [key]: result.data });
      else dropped.push(key);
    }
    if (dropped.length > 0) logAgentd("core settings file had values this build cannot read; dropped them", { keys: dropped.sort().join(",") });
  }

  private async persist(revision: number, settings: CoreSettingsPatch): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}-${this.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, revision, settings }, null, 2)}\n`, { mode: 0o600 });
    await renameWithRetry(temporary, this.file);
    this.revision = revision;
    this.set = settings;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
