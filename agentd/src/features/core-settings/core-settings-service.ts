import { logAgentd } from "../../local-log.js";
import type { EventPayload } from "../slice-contract.js";
import type { CoreSettingsSnapshot, CoreSettingsStore } from "./core-settings-store.js";
import type { CoreSettingsPatch, CoreSettingsValues } from "./schema.js";

export interface CoreSettingsApplyFailure {
  key: string;
  message: string;
}

export interface CoreSettingsServiceDependencies {
  /** Applies the values that differ from `previous` to the running daemon. */
  apply: (next: CoreSettingsValues, previous: CoreSettingsValues) => Promise<CoreSettingsApplyFailure[]>;
  broadcast: (event: EventPayload) => void;
}

export interface CoreSettingsUpdateResult {
  snapshot: CoreSettingsSnapshot;
  changed: boolean;
  /** Values stored but not applied to the running daemon. */
  failures: CoreSettingsApplyFailure[];
}

/** `commandId`: the seed or update command whose result this snapshot reports. */
export function coreSettingsSnapshotEvent(snapshot: CoreSettingsSnapshot, commandId?: string): EventPayload {
  return {
    type: "coreSettingsSnapshot",
    revision: snapshot.revision,
    settings: snapshot.settings,
    unsetKeys: snapshot.unsetKeys,
    ...(commandId ? { commandId } : {}),
  };
}

/**
 * Every change to the core settings, whether the Mac app saved it or the CLI or
 * main agent set it, goes store, then apply, then broadcast, so all clients see
 * the same revision (docs/multi-platform-plan.md section 5.3). Changes run one
 * at a time in arrival order, so the running daemon always ends on the value
 * the store keeps, even when two clients set the same key at once.
 */
export class CoreSettingsService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: CoreSettingsStore, private readonly deps: CoreSettingsServiceDependencies) {}

  get ready(): Promise<void> {
    return this.store.ready;
  }

  snapshot(): CoreSettingsSnapshot {
    return this.store.snapshot();
  }

  /** Every value, the defaults included for keys no client has set. */
  async values(): Promise<CoreSettingsValues> {
    await this.ready;
    return this.store.snapshot().settings;
  }

  /** The Mac app's one-time hand-over of its copy. Returns false, changing nothing, when every key was already set. */
  seed(values: Record<string, unknown>, commandId?: string): Promise<boolean> {
    return this.enqueue(async () => {
      const before = this.store.snapshot();
      const result = await this.store.seed(values);
      if (!result.changed) return false;
      if (result.defaulted.length > 0) {
        logAgentd("core settings hand-over had values this build cannot use; kept the defaults", { keys: result.defaulted.join(",") });
      }
      const after = this.store.snapshot();
      await this.deps.apply(after.settings, before.settings);
      this.deps.broadcast(coreSettingsSnapshotEvent(after, commandId));
      return true;
    });
  }

  update(patch: CoreSettingsPatch, commandId?: string): Promise<CoreSettingsUpdateResult> {
    return this.enqueue(async () => {
      const before = this.store.snapshot();
      const after = await this.store.update(patch);
      const changed = after.revision !== before.revision;
      const failures = changed ? await this.deps.apply(after.settings, before.settings) : [];
      if (changed) this.deps.broadcast(coreSettingsSnapshotEvent(after, commandId));
      return { snapshot: after, changed, failures };
    });
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.ready).then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
