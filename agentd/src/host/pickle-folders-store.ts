import path from "node:path";
import { HostDocumentStore } from "./host-document-store.js";
import { EMPTY_PICKLE_FOLDERS, normalizeFolders, PickleFoldersSchema, type PickleFolders } from "./pickle-folders-policy.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

export const PICKLE_FOLDERS_FILE = "pickle-folders.json";

/** `<appSupportDir>/Host/pickle-folders.json`, next to the daemon registry. */
export function pickleFoldersPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, PICKLE_FOLDERS_FILE);
}

export interface PickleFoldersSnapshot {
  /** Grows by one on every change. */
  readonly revision: number;
  /** Whether the Mac app has handed over its own copy yet. */
  readonly seeded: boolean;
  readonly folders: PickleFolders;
}

export interface PickleFoldersSeedResult {
  readonly changed: boolean;
  readonly snapshot: PickleFoldersSnapshot;
}

function snapshotOf(state: { revision: number; seeded: boolean; value: PickleFolders }): PickleFoldersSnapshot {
  return { revision: state.revision, seeded: state.seeded, folders: state.value };
}

/** The Host's recent and pinned Pickle folders (step 2e). See `HostDocumentStore` for how the file is written. */
export class PickleFoldersStore {
  private readonly document: HostDocumentStore<PickleFolders>;
  readonly ready: Promise<void>;

  /** `home` is what `~` expands to (the Host's own by default); the service reads it too. */
  constructor(file: string, readonly home?: string, now: () => number = Date.now) {
    this.document = new HostDocumentStore(file, { key: "folders", schema: PickleFoldersSchema, empty: EMPTY_PICKLE_FOLDERS, label: "pickle folders" }, now);
    this.ready = this.document.ready;
  }

  snapshot(): PickleFoldersSnapshot {
    return snapshotOf(this.document.state());
  }

  /** Takes the app's lists while the store is unseeded, normalized as every change is. */
  async seed(offered: unknown): Promise<PickleFoldersSeedResult> {
    const result = await this.document.seed(offered, (folders) => normalizeFolders(folders, this.home));
    return { changed: result.changed, snapshot: snapshotOf(result.state) };
  }

  async update(change: (folders: PickleFolders) => PickleFolders): Promise<PickleFoldersSnapshot> {
    return snapshotOf(await this.document.update(change));
  }
}
