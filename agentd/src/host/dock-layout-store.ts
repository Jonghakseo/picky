import path from "node:path";
import { DockLayoutSchema, EMPTY_DOCK_LAYOUT, type DockLayout } from "./dock-layout-policy.js";
import { HostDocumentStore } from "./host-document-store.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

export const DOCK_LAYOUT_FILE = "dock-layout.json";

/** `<appSupportDir>/Host/dock-layout.json`, next to the daemon registry. */
export function dockLayoutPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, DOCK_LAYOUT_FILE);
}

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

function snapshotOf(state: { revision: number; seeded: boolean; value: DockLayout }): DockLayoutSnapshot {
  return { revision: state.revision, seeded: state.seeded, layout: state.value };
}

/**
 * The Host's dock layout file (docs/multi-platform-plan.md 5.2, step 2e), `<appSupportDir>/Host/dock-layout.json`. See
 * `HostDocumentStore` for how it is written and what happens to a file it cannot read.
 */
export class DockLayoutStore {
  private readonly document: HostDocumentStore<DockLayout>;
  readonly ready: Promise<void>;

  constructor(file: string, now: () => number = Date.now) {
    this.document = new HostDocumentStore(file, { key: "layout", schema: DockLayoutSchema, empty: EMPTY_DOCK_LAYOUT, label: "dock layout" }, now);
    this.ready = this.document.ready;
  }

  snapshot(): DockLayoutSnapshot {
    return snapshotOf(this.document.state());
  }

  /** Takes the app's layout while the store is unseeded; see `HostDocumentStore.seed`. */
  async seed(offered: unknown): Promise<DockLayoutSeedResult> {
    const result = await this.document.seed(offered);
    return { changed: result.changed, snapshot: snapshotOf(result.state) };
  }

  async update(change: (layout: DockLayout) => DockLayout): Promise<DockLayoutSnapshot> {
    return snapshotOf(await this.document.update(change));
  }
}
