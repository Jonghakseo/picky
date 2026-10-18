import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { logAgentd } from "../../local-log.js";
import { CORE_SETTING_KEYS, CoreSettingsValuesSchema, type CoreSettingsPatch, type CoreSettingsValues } from "./schema.js";

const CoreSettingsFileSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  settings: z.record(z.string(), z.unknown()),
});

export interface CoreSettingsSnapshot {
  revision: number;
  /** Absent until a client seeded the store. */
  settings?: CoreSettingsValues;
}

export class CoreSettingsNotSeededError extends Error {
  constructor() {
    super("Core settings have not been handed over by the Picky app yet.");
    this.name = "CoreSettingsNotSeededError";
  }
}

/**
 * The primary daemon's core settings file, `<app support>/Core/settings.json`
 * (docs/multi-platform-plan.md section 5.3). Only the primary daemon constructs
 * it, so there is one writer. Writes go through a temporary file and a rename,
 * so a crash never leaves half a file, and run one at a time.
 *
 * The file is read key by key. A value this build cannot read, or a key it does
 * not know (a newer build wrote it), is dropped and the rest is kept. Until every
 * key is present the store reports no settings, and the Mac app's seed then
 * fills only the missing keys, so adding a key in a later release never discards
 * values the daemon already holds. Only a file that is not valid JSON is set
 * aside.
 */
export class CoreSettingsStore {
  readonly ready: Promise<void>;
  private revision = 0;
  /** What the file holds; may lack keys until the app seeds them. */
  private stored: CoreSettingsPatch = {};
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    this.ready = this.load();
  }

  snapshot(): CoreSettingsSnapshot {
    const settings = this.complete();
    return settings ? { revision: this.revision, settings } : { revision: this.revision };
  }

  /**
   * Fills the keys the store lacks from the app's values; keys it already holds
   * keep their value. Returns false, changing nothing, when no key was missing.
   */
  seed(values: CoreSettingsValues): Promise<boolean> {
    return this.enqueue(async () => {
      if (this.complete()) return false;
      const next = CoreSettingsValuesSchema.parse({ ...values, ...this.stored });
      await this.persist(this.revision + 1, next);
      return true;
    });
  }

  /** Applies `patch` to the stored values. A patch that changes nothing keeps the revision. */
  update(patch: CoreSettingsPatch): Promise<CoreSettingsSnapshot> {
    return this.enqueue(async () => {
      const stored = this.complete();
      if (!stored) throw new CoreSettingsNotSeededError();
      const next = CoreSettingsValuesSchema.parse({ ...stored, ...patch });
      const changed = CORE_SETTING_KEYS.some((key) => !isDeepStrictEqual(next[key], stored[key]));
      if (changed) await this.persist(this.revision + 1, next);
      return this.snapshot();
    });
  }

  private complete(): CoreSettingsValues | undefined {
    if (!CORE_SETTING_KEYS.every((key) => key in this.stored)) return undefined;
    return structuredClone(this.stored) as CoreSettingsValues;
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logAgentd("core settings file unreadable; starting without settings", { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    let parsed: z.infer<typeof CoreSettingsFileSchema>;
    try {
      parsed = CoreSettingsFileSchema.parse(JSON.parse(raw));
    } catch (error) {
      const aside = `${this.file}.invalid-${this.now()}`;
      await rename(this.file, aside).catch(() => undefined);
      logAgentd("core settings file failed validation; set aside", { aside, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.revision = parsed.revision;
    const dropped: string[] = [];
    const shape: Record<string, z.ZodType> = CoreSettingsValuesSchema.shape;
    for (const [key, value] of Object.entries(parsed.settings)) {
      const result = Object.hasOwn(shape, key) ? shape[key]!.safeParse(value) : undefined;
      if (result?.success) Object.assign(this.stored, { [key]: result.data });
      else dropped.push(key);
    }
    if (dropped.length > 0) logAgentd("core settings file had values this build cannot read; dropped them", { keys: dropped.sort().join(",") });
  }

  private async persist(revision: number, settings: CoreSettingsValues): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}-${this.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, revision, settings }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    this.revision = revision;
    this.stored = settings;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
