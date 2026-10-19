import type { EventPayload } from "../slice-contract.js";
import type { CoreSettingsSnapshot, CoreSettingsStore } from "./core-settings-store.js";
import type { CoreSettingsPatch, CoreSettingsValues } from "./schema.js";

/** How long a CLI request waits for the Mac app's first hand-over of the core settings. */
export const CORE_SETTINGS_SEED_WAIT_MS = 3000;

export const CORE_SETTINGS_UNAVAILABLE_MESSAGE = "Core settings are not available until the Picky app connects";

export interface CoreSettingsApplyFailure {
  key: string;
  message: string;
}

export interface CoreSettingsServiceDependencies {
  /** Applies stored values to the running daemon; `previous` is absent after the first seed. */
  apply: (next: CoreSettingsValues, previous?: CoreSettingsValues) => Promise<CoreSettingsApplyFailure[]>;
  broadcast: (event: EventPayload) => void;
}

export interface CoreSettingsUpdateResult {
  snapshot: CoreSettingsSnapshot;
  changed: boolean;
  /** Values stored but not applied to the running daemon. */
  failures: CoreSettingsApplyFailure[];
}

export function coreSettingsSnapshotEvent(snapshot: CoreSettingsSnapshot): EventPayload {
  return { type: "coreSettingsSnapshot", revision: snapshot.revision, ...(snapshot.settings ? { settings: snapshot.settings } : {}) };
}

/**
 * Every change to the core settings, whether the Mac app saved it or the CLI or
 * main agent set it, goes store, then apply, then broadcast, so all clients see
 * the same revision (docs/multi-platform-plan.md section 5.3).
 */
export class CoreSettingsService {
  private readonly seedWaiters = new Set<(values: CoreSettingsValues) => void>();

  constructor(private readonly store: CoreSettingsStore, private readonly deps: CoreSettingsServiceDependencies) {}

  get ready(): Promise<void> {
    return this.store.ready;
  }

  snapshot(): CoreSettingsSnapshot {
    return this.store.snapshot();
  }

  /**
   * The stored values, or `undefined` when the app has not handed them over
   * within `timeoutMs`. The wait never keeps the process alive.
   */
  async valuesWhenSeeded(timeoutMs: number = CORE_SETTINGS_SEED_WAIT_MS): Promise<CoreSettingsValues | undefined> {
    await this.ready;
    const stored = this.store.snapshot().settings;
    if (stored || timeoutMs <= 0) return stored;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.seedWaiters.delete(onSeed);
        resolve(undefined);
      }, timeoutMs);
      timer.unref();
      const onSeed = (values: CoreSettingsValues) => {
        clearTimeout(timer);
        resolve(values);
      };
      this.seedWaiters.add(onSeed);
    });
  }

  /** Stores the app's first values. Returns false, applying nothing, when already seeded. */
  async seed(values: CoreSettingsValues): Promise<boolean> {
    const applied = await this.store.seed(values);
    const snapshot = this.store.snapshot();
    if (applied && snapshot.settings) {
      await this.deps.apply(snapshot.settings);
      this.deps.broadcast(coreSettingsSnapshotEvent(snapshot));
    }
    const seeded = this.store.snapshot().settings;
    if (seeded) {
      const waiters = [...this.seedWaiters];
      this.seedWaiters.clear();
      for (const release of waiters) release(seeded);
    }
    return applied;
  }

  async update(patch: CoreSettingsPatch): Promise<CoreSettingsUpdateResult> {
    // Read before queueing: a stale `previous` only makes `apply` re-apply values, never skip one.
    const before = this.store.snapshot();
    const after = await this.store.update(patch);
    const changed = after.revision !== before.revision;
    const failures = changed && after.settings ? await this.deps.apply(after.settings, before.settings) : [];
    if (changed) this.deps.broadcast(coreSettingsSnapshotEvent(after));
    return { snapshot: after, changed, failures };
  }
}
