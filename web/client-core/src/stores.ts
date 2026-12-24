/**
 * What client-core remembers for itself. client-core is the only writer, so a store is a plain synchronous map with no change
 * events. In memory for now; the next implementation is a SQLite file under the support folder (`node:sqlite` is synchronous
 * too), and `flush` is where it finishes pending writes before the shell quits.
 */
import type { DraftState } from "./page/protocol";

export interface DraftStore {
  get(draftId: string): DraftState | undefined;
  set(draftId: string, draft: DraftState): void;
  delete(draftId: string): void;
  ids(): string[];
}

/** Only a choice the user made. The default selection and the armed target are never stored. */
export interface SelectionStore {
  get(): string | undefined;
  set(sessionId: string | undefined): void;
}

export interface ClientStores {
  drafts: DraftStore;
  selection: SelectionStore;
  flush(): Promise<void>;
}

export function memoryStores(): ClientStores {
  const drafts = new Map<string, DraftState>();
  let selected: string | undefined;
  return {
    drafts: {
      get: (draftId) => drafts.get(draftId),
      set: (draftId, draft) => void drafts.set(draftId, draft),
      delete: (draftId) => void drafts.delete(draftId),
      ids: () => [...drafts.keys()],
    },
    selection: { get: () => selected, set: (sessionId) => { selected = sessionId; } },
    flush: async () => {},
  };
}
