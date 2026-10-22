import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { DockLayoutSchema, EMPTY_DOCK_LAYOUT, type DockLayout } from "./dock-layout-policy.js";
import { logHost } from "./log.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

export const DOCK_LAYOUT_FILE = "dock-layout.json";

/** `<appSupportDir>/Host/dock-layout.json`, next to the daemon registry. */
export function dockLayoutPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, DOCK_LAYOUT_FILE);
}

const DockLayoutFileSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  seeded: z.boolean(),
  layout: DockLayoutSchema,
});

export interface DockLayoutSnapshot {
  /** Grows by one on every change, so a client can tell a newer snapshot from an older one. */
  readonly revision: number;
  /**
   * Whether the Mac app has handed over its own copy yet. An empty layout with `seeded: true` is a dock the user
   * emptied on purpose; it must not be seeded again.
   */
  readonly seeded: boolean;
  readonly layout: DockLayout;
}

export interface DockLayoutSeedResult {
  /** False when the store was already seeded: the offered layout was ignored. */
  readonly changed: boolean;
  readonly snapshot: DockLayoutSnapshot;
}

/**
 * The Host's dock layout file (docs/multi-platform-plan.md 5.2, step 2e). Unlike `daemons.json` it is the user's
 * arrangement and cannot be rebuilt, so every change is written before it is published: a write that fails leaves
 * the previous layout in place and rejects.
 *
 * Writes run one at a time through a temporary file and a rename, so a crash leaves the previous file or the new one,
 * never half of either. A file that cannot be read or does not validate is moved aside as
 * `dock-layout.json.corrupt-<time>` and the store starts unseeded and empty, so the Mac app can hand its own copy over
 * again. A missing file is the same: unseeded.
 *
 * The app's older copy is accepted once (`seed`). It replaces the layout wholesale, because it is the only copy
 * that holds the user's arrangement; whoever wires this in must seed before anything else changes the layout.
 */
export class DockLayoutStore {
  readonly ready: Promise<void>;
  private current: DockLayoutSnapshot = { revision: 0, seeded: false, layout: EMPTY_DOCK_LAYOUT };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.ready = this.load();
  }

  snapshot(): DockLayoutSnapshot {
    return this.current;
  }

  /**
   * Takes the app's layout while the store is unseeded and marks it seeded. After that it changes nothing and returns
   * the current snapshot, so an app that quit halfway can offer its copy again, and two clients cannot both win.
   * A layout that fails validation rejects and leaves the store unseeded.
   */
  seed(offered: unknown): Promise<DockLayoutSeedResult> {
    return this.enqueue(async () => {
      if (this.current.seeded) return { changed: false, snapshot: this.current };
      const layout = DockLayoutSchema.parse(offered);
      return { changed: true, snapshot: await this.persist({ revision: this.current.revision + 1, seeded: true, layout }) };
    });
  }

  /**
   * Replaces the layout with what `change` makes of the current one. A change that leaves the layout as it was keeps
   * the revision and writes nothing. It does not touch `seeded`.
   */
  update(change: (layout: DockLayout) => DockLayout): Promise<DockLayoutSnapshot> {
    return this.enqueue(async () => {
      const layout = change(this.current.layout);
      if (isDeepStrictEqual(layout, this.current.layout)) return this.current;
      return this.persist({ revision: this.current.revision + 1, seeded: this.current.seeded, layout });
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
      const { version: _version, ...snapshot } = DockLayoutFileSchema.parse(JSON.parse(raw));
      this.current = snapshot;
    } catch {
      await this.setAside("invalid");
    }
  }

  private async setAside(reason: string): Promise<void> {
    const aside = `${this.file}.corrupt-${this.now()}`;
    const moved = await rename(this.file, aside).then(() => true, () => false);
    logHost("dock layout file set aside; starting unseeded", { reason, moved });
  }

  private async persist(next: DockLayoutSnapshot): Promise<DockLayoutSnapshot> {
    const directory = path.dirname(this.file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}-${this.now()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, this.file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    this.current = next;
    return next;
  }

  /** One operation at a time, in arrival order; a failed one does not stop the ones behind it. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
