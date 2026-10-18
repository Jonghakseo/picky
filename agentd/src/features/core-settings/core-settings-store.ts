import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { logAgentd } from "../../local-log.js";
import { CoreSettingsValuesSchema, type CoreSettingsPatch, type CoreSettingsValues } from "./schema.js";

const CoreSettingsFileSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  settings: CoreSettingsValuesSchema,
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
 * so a crash never leaves half a file, and run one at a time. A file that fails
 * validation is set aside rather than overwritten; the store then reports no
 * settings and the Mac app seeds it again from its own copy.
 */
export class CoreSettingsStore {
  readonly ready: Promise<void>;
  private current: CoreSettingsSnapshot = { revision: 0 };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    this.ready = this.load();
  }

  snapshot(): CoreSettingsSnapshot {
    return this.current.settings
      ? { revision: this.current.revision, settings: { ...this.current.settings } }
      : { revision: this.current.revision };
  }

  /** Stores the first values. Returns false, changing nothing, once the store holds settings. */
  seed(values: CoreSettingsValues): Promise<boolean> {
    return this.enqueue(async () => {
      if (this.current.settings) return false;
      await this.persist(this.current.revision + 1, CoreSettingsValuesSchema.parse(values));
      return true;
    });
  }

  /** Applies `patch` to the stored values. A patch that changes nothing keeps the revision. */
  update(patch: CoreSettingsPatch): Promise<CoreSettingsSnapshot> {
    return this.enqueue(async () => {
      const stored = this.current.settings;
      if (!stored) throw new CoreSettingsNotSeededError();
      const next = CoreSettingsValuesSchema.parse({ ...stored, ...patch });
      const changed = (Object.keys(next) as Array<keyof CoreSettingsValues>).some((key) => next[key] !== stored[key]);
      if (changed) await this.persist(this.current.revision + 1, next);
      return this.snapshot();
    });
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
    try {
      const parsed = CoreSettingsFileSchema.parse(JSON.parse(raw));
      this.current = { revision: parsed.revision, settings: parsed.settings };
    } catch (error) {
      const aside = `${this.file}.invalid-${this.now()}`;
      await rename(this.file, aside).catch(() => undefined);
      logAgentd("core settings file failed validation; set aside", { aside, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async persist(revision: number, settings: CoreSettingsValues): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}-${this.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, revision, settings }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    this.current = { revision, settings };
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
