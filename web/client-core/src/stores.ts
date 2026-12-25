/**
 * What client-core remembers for itself. client-core is the only writer, so a store is a plain synchronous map with no change
 * events. Two implementations: in memory for tests, and a SQLite file under the support folder (`sqlite-stores.ts`), which `flush`
 * brings up to date before the shell quits.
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

/** What a page keeps for one display, by names of its own: the open card, what is minimized or folded, sizes. */
export interface DisplayStore {
  get(display: string): Readonly<Record<string, unknown>>;
  /** Undefined forgets the value. */
  set(display: string, key: string, value: unknown): void;
}

/** Reads the daemon did not confirm yet, each with the state of the Pickle the user saw (`UnreadMarks`). */
export interface ReadStore {
  entries(): Array<[sessionId: string, seen: string]>;
  set(sessionId: string, seen: string): void;
  delete(sessionId: string): void;
}

/** The last message of each conversation this device showed to its end. */
export interface PositionStore {
  get(sessionId: string): string | undefined;
  set(sessionId: string, messageId: string): void;
  delete(sessionId: string): void;
  ids(): string[];
}

/** Values by a key, in a shape their owner checks when it reads one. */
export interface RecordStore {
  get(key: string): unknown;
  /** Undefined forgets the value. */
  set(key: string, value: unknown): void;
  ids(): string[];
}

export interface ClientStores {
  drafts: DraftStore;
  selection: SelectionStore;
  displays: DisplayStore;
  reads: ReadStore;
  positions: PositionStore;
  /** Unsent review work by Pickle, and pinned branches by repository (`documents/reviews.ts`). */
  reviews: RecordStore;
  branchPins: RecordStore;
  /** The dock's layout as the Host last sent it (`fold/dock.ts`). */
  dockCopies: RecordStore;
  flush(): Promise<void>;
  /** After `flush`: nothing is written any more. */
  close?(): void;
}

/** Called after every change; `value` undefined means the entry is gone. */
export type OnStored = (table: StoreTable, key: string, value: unknown) => void;
export type StoreTable = "drafts" | "displays" | "reads" | "selection" | "positions" | "reviews" | "branchPins" | "dockCopies";
export type StoredState = Record<StoreTable, Map<string, unknown>>;

export function emptyStoredState(): StoredState {
  return { drafts: new Map(), displays: new Map(), reads: new Map(), selection: new Map(), positions: new Map(), reviews: new Map(), branchPins: new Map(), dockCopies: new Map() };
}

const SELECTED = "sessionId";

export function memoryStores(state: StoredState = emptyStoredState(), onStored: OnStored = () => {}): ClientStores {
  const drafts = state.drafts as Map<string, DraftState>;
  const displays = state.displays as Map<string, Readonly<Record<string, unknown>>>;
  const reads = state.reads as Map<string, string>;
  const selection = state.selection as Map<string, string>;
  const positions = state.positions as Map<string, string>;
  const put = <T>(table: StoreTable, map: Map<string, T>, key: string, value: T | undefined): void => {
    if (value === undefined) {
      if (!map.delete(key)) return;
    } else map.set(key, value);
    onStored(table, key, value);
  };
  const records = (table: "reviews" | "branchPins" | "dockCopies"): RecordStore => ({
    get: (key) => state[table].get(key),
    set: (key, value) => put(table, state[table], key, value),
    ids: () => [...state[table].keys()],
  });
  return {
    drafts: {
      get: (draftId) => drafts.get(draftId),
      set: (draftId, draft) => put("drafts", drafts, draftId, draft),
      delete: (draftId) => put("drafts", drafts, draftId, undefined),
      ids: () => [...drafts.keys()],
    },
    selection: { get: () => selection.get(SELECTED), set: (sessionId) => put("selection", selection, SELECTED, sessionId) },
    displays: {
      get: (display) => displays.get(display) ?? {},
      set: (display, key, value) => {
        const { [key]: _replaced, ...others } = displays.get(display) ?? {};
        const next = value === undefined ? others : { ...others, [key]: value };
        put("displays", displays, display, Object.keys(next).length === 0 ? undefined : next);
      },
    },
    reads: {
      entries: () => [...reads],
      set: (sessionId, seen) => put("reads", reads, sessionId, seen),
      delete: (sessionId) => put("reads", reads, sessionId, undefined),
    },
    positions: {
      get: (sessionId) => positions.get(sessionId),
      set: (sessionId, messageId) => put("positions", positions, sessionId, messageId),
      delete: (sessionId) => put("positions", positions, sessionId, undefined),
      ids: () => [...positions.keys()],
    },
    reviews: records("reviews"),
    branchPins: records("branchPins"),
    dockCopies: records("dockCopies"),
    flush: async () => {},
  };
}
