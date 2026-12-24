import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { renameWithRetry } from "../platform/atomic-file.js";
import { logHost } from "./log.js";

/**
 * A document the Host keeps for the user (docs/multi-platform-plan.md step 2e): the dock layout and the Pickle folders.
 * Unlike `daemons.json` it is the user's own data and cannot be rebuilt, so every change is written before it is published: a
 * write that fails leaves the previous document in place and rejects.
 *
 * The file is `{ version: 1, revision, seeded, <key>: document }`. Writes run one at a time through a temporary file and a
 * rename, so a crash leaves the previous file or the new one, never half of either. A file that cannot be read or does not
 * validate is moved aside as `<file>.corrupt-<time>` and the store starts unseeded and empty, so the Mac app can hand its own
 * copy over again. A missing file is the same: unseeded.
 *
 * The app's older copy is accepted once (`seed`). It replaces the document wholesale, because it is the only copy that
 * holds what the user arranged; whoever wires a store in must seed before anything else changes the document.
 */
export interface HostDocumentState<T> {
  /** Grows by one on every change, so a client can tell a newer snapshot from an older one. */
  readonly revision: number;
  /** Whether the Mac app has handed its own copy over yet. An empty document with `seeded: true` is one the user emptied on purpose. */
  readonly seeded: boolean;
  readonly value: T;
}

export interface HostDocumentSeedResult<T> {
  /** False when the store was already seeded: the offered document was ignored. */
  readonly changed: boolean;
  readonly state: HostDocumentState<T>;
}

export interface HostDocumentOptions<T> {
  /** The property of the file that holds the document. */
  readonly key: string;
  readonly schema: z.ZodType<T>;
  readonly empty: T;
  /** Names the document in the log line for a file set aside. */
  readonly label: string;
}

const FileHeaderSchema = z.object({ version: z.literal(1), revision: z.number().int().nonnegative(), seeded: z.boolean() }).passthrough();

export class HostDocumentStore<T> {
  readonly ready: Promise<void>;
  private current: HostDocumentState<T>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly options: HostDocumentOptions<T>,
    private readonly now: () => number = Date.now,
  ) {
    this.current = { revision: 0, seeded: false, value: options.empty };
    this.ready = this.load();
  }

  state(): HostDocumentState<T> {
    return this.current;
  }

  /**
   * Takes the app's document while the store is unseeded and marks it seeded. After that it changes nothing and returns the
   * current state, so an app that quit halfway can offer its copy again, and two clients cannot both win. A document that
   * fails validation rejects and leaves the store unseeded.
   */
  seed(offered: unknown, normalize: (value: T) => T = (value) => value): Promise<HostDocumentSeedResult<T>> {
    return this.enqueue(async () => {
      if (this.current.seeded) return { changed: false, state: this.current };
      const value = normalize(this.options.schema.parse(offered));
      return { changed: true, state: await this.persist({ revision: this.current.revision + 1, seeded: true, value }) };
    });
  }

  /**
   * Replaces the document with what `change` makes of the current one. A change that leaves it as it was keeps the revision and
   * writes nothing. It does not touch `seeded`.
   */
  update(change: (value: T) => T): Promise<HostDocumentState<T>> {
    return this.enqueue(async () => {
      const value = change(this.current.value);
      if (isDeepStrictEqual(value, this.current.value)) return this.current;
      return this.persist({ revision: this.current.revision + 1, seeded: this.current.seeded, value });
    });
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      await this.setAside("unreadable");
      return;
    }
    try {
      const header = FileHeaderSchema.parse(JSON.parse(raw));
      this.current = { revision: header.revision, seeded: header.seeded, value: this.options.schema.parse(header[this.options.key]) };
    } catch {
      await this.setAside("invalid");
    }
  }

  private async setAside(reason: string): Promise<void> {
    const aside = `${this.file}.corrupt-${this.now()}`;
    const moved = await renameWithRetry(this.file, aside).then(() => true, () => false);
    logHost(`${this.options.label} file set aside; starting unseeded`, { reason, moved });
  }

  private async persist(next: HostDocumentState<T>): Promise<HostDocumentState<T>> {
    const directory = path.dirname(this.file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}-${this.now()}.tmp`;
    try {
      const body = { version: 1, revision: next.revision, seeded: next.seeded, [this.options.key]: next.value };
      await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
      await renameWithRetry(temporary, this.file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    this.current = next;
    return next;
  }

  /** One operation at a time, in arrival order; a failed one does not stop the ones behind it. */
  private enqueue<R>(work: () => Promise<R>): Promise<R> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
