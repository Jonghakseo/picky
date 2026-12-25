/** The Memory page's state (`PickyHubMemoryViewModel`, `PickyHubMemoryDreamingViewModel`): the list and its edits, and automatic cleanup. */
import { signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../../../i18n";
import { failureText, settled, type Failure, type Result } from "../../plugins/shared/result";
import type { AppliedBatch, CleanupChange, CleanupProposal, CleanupRule, CleanupState } from "./cleanup";
import { NO_FILTER, NO_LOCKS, validFilter, type LockKind, type MemoryDraft, type MemoryEntry, type MemoryFilter, type MemoryLocks, type MemorySnapshot } from "./presentation";

export type MemoryErrorCode = "notFound" | "duplicateTitle" | "invalid" | "busy";
type Answer<Value = void> = Promise<Result<Value, MemoryErrorCode>>;
/** Every cleanup command answers with the whole state, also when it was refused. */
export type CleanupAnswer = Promise<Result<CleanupState, MemoryErrorCode> & { state?: CleanupState }>;

export interface MemoryPort {
  list(): Answer<MemorySnapshot>;
  /** With an id, in the place of that memory. */
  save(draft: MemoryDraft, id?: string): Answer;
  remove(id: string): Answer;
  setLocks(id: string, locks: MemoryLocks): Answer;
  cleanup: {
    read(): CleanupAnswer;
    setEnabled(isOn: boolean): CleanupAnswer;
    run(): CleanupAnswer;
    cancel(): CleanupAnswer;
    apply(proposal: string, changes: readonly string[]): CleanupAnswer;
    discard(proposal: string): CleanupAnswer;
    undo(backup: string): CleanupAnswer;
    /** `origin`: the suggestion it was written on. */
    addRule(text: string, origin?: string): CleanupAnswer;
    updateRule(id: string, text: string): CleanupAnswer;
    removeRule(id: string): CleanupAnswer;
  };
}

export interface Notice {
  text: string;
  isError: boolean;
}
export interface MemoryState {
  snapshot?: MemorySnapshot;
  isLoading: boolean;
  loadError?: string;
  filter: MemoryFilter;
  feedback?: Notice;
  cleanup?: CleanupState;
  /** A cleanup command is on its way. */
  isSending: boolean;
  cleanupNotice?: Notice;
}

export interface MemoryModel {
  state: ReadonlySignal<MemoryState>;
  home?: string;
  /** The page was opened: agents write memories during their turns. */
  open(): void;
  refresh(): Promise<void>;
  filter(part: Partial<MemoryFilter>): void;
  clearFilters(): void;
  /** What went wrong, for the editor. */
  save(draft: MemoryDraft, original?: MemoryEntry): Promise<string | undefined>;
  remove(entry: MemoryEntry): Promise<void>;
  setLock(entry: MemoryEntry, kind: LockKind, isOn: boolean): Promise<string | undefined>;
  /** The daemon's own announcement, not an answer. */
  receiveCleanup(state: CleanupState): void;
  setCleanup(isOn: boolean): Promise<void>;
  runCleanup(): Promise<void>;
  stopCleanup(): Promise<void>;
  /** These say whether it was done, so a dialog can close. */
  apply(proposal: CleanupProposal, changes: readonly string[]): Promise<boolean>;
  discard(proposal: CleanupProposal): Promise<boolean>;
  undo(batch: AppliedBatch): Promise<void>;
  addRule(text: string, origin?: string): Promise<CleanupRule | undefined>;
  updateRule(rule: CleanupRule, text: string): Promise<CleanupRule | undefined>;
  removeRule(rule: CleanupRule): Promise<void>;
  /** For every memory the suggestion would change; their other locks stay. */
  lockChange(change: CleanupChange, kind: LockKind, isOn: boolean): Promise<void>;
}

export function memoryFailureText(failure: Failure<MemoryErrorCode>): string {
  if (failure.kind === "timedOut") return t("hub.memory.error.timedOut");
  switch (failure.kind === "rejected" ? failure.code : undefined) {
    case "duplicateTitle": return t("hub.memory.error.duplicateTitle");
    case "notFound": return t("hub.memory.error.notFound");
    case "busy": return t("hub.memory.error.busy");
    case "invalid": return t("hub.memory.error.invalid");
    default: return failureText(failure);
  }
}

export function createMemory(port: MemoryPort, options: { home?: string } = {}): MemoryModel {
  const state = signal<MemoryState>({ isLoading: false, filter: NO_FILTER, isSending: false });
  const set = (part: Partial<MemoryState>): void => { state.value = { ...state.peek(), ...part }; };
  let turn = 0;

  const refresh = async (): Promise<void> => {
    const own = ++turn;
    set({ isLoading: true });
    const result = await settled(port.list());
    // A later refresh owns the list.
    if (own !== turn) return;
    if (result.ok) set({ isLoading: false, loadError: undefined, snapshot: result.value, filter: validFilter(state.peek().filter, result.value) });
    else set({ isLoading: false, loadError: memoryFailureText(result.failure) });
  };
  const current = (id: string): MemoryEntry | undefined => state.peek().snapshot?.entries.find((entry) => entry.memoryId === id);
  const setLock = (entry: MemoryEntry, kind: LockKind, isOn: boolean): Answer => settled(port.setLocks(entry.memoryId, { ...((current(entry.memoryId) ?? entry).locks ?? NO_LOCKS), [kind]: isOn }));

  const accept = (next: CleanupState): void => {
    const before = state.peek().cleanup;
    set({ cleanup: next });
    // A cleanup that just ended and changed memories by itself.
    if (before?.running && !next.running && next.undo?.source === "auto" && next.undo.backupId !== before.undo?.backupId) void refresh();
  };
  const send = async (command: () => CleanupAnswer): Promise<CleanupState | undefined> => {
    set({ isSending: true, cleanupNotice: undefined });
    let answered: CleanupState | undefined;
    const result = await settled<CleanupState, MemoryErrorCode>(command().then((answer) => { answered = answer.ok ? answer.value : answer.state; return answer; }));
    set({ isSending: false });
    if (answered) accept(answered);
    if (result.ok) return result.value;
    set({ cleanupNotice: { text: t("hub.memory.dreaming.error", memoryFailureText(result.failure)), isError: true } });
    return undefined;
  };
  const { cleanup } = port;

  return {
    state, get home() { return options.home; }, refresh,
    open() {
      void refresh();
      void send(cleanup.read);
    },
    filter: (part) => set({ filter: { ...state.peek().filter, ...part } }),
    clearFilters: () => set({ filter: NO_FILTER }),
    async save(draft, original) {
      set({ feedback: undefined });
      const result = await settled(port.save(draft, original?.memoryId));
      if (result.ok) {
        const title = draft.title.trim();
        set({ feedback: { text: original ? t("hub.memory.feedback.saved", title) : t("hub.memory.feedback.added", title), isError: false } });
        await refresh();
        return undefined;
      }
      // It was changed elsewhere: the list shows what it is now.
      if (result.failure.kind === "rejected" && result.failure.code === "notFound") await refresh();
      return memoryFailureText(result.failure);
    },
    async remove({ memoryId, title }) {
      set({ feedback: undefined });
      const result = await settled(port.remove(memoryId));
      set({ feedback: result.ok ? { text: t("hub.memory.feedback.deleted", title), isError: false } : { text: t("hub.memory.error.delete", memoryFailureText(result.failure)), isError: true } });
      await refresh();
    },
    async setLock(entry, kind, isOn) {
      const result = await setLock(entry, kind, isOn);
      await refresh();
      return result.ok ? undefined : memoryFailureText(result.failure);
    },
    receiveCleanup: accept,
    async setCleanup(isOn) { await send(() => cleanup.setEnabled(isOn)); },
    async runCleanup() { await send(cleanup.run); },
    async stopCleanup() { await send(cleanup.cancel); },
    async apply({ id }, changes) {
      const next = await send(() => cleanup.apply(id, changes));
      if (!next) return false;
      // The status line names what was applied; only the rest is said here.
      const left = changes.length - (next.undo?.source === "review" ? next.undo.changeCount : 0);
      if (left > 0) set({ cleanupNotice: { text: t("hub.memory.dreaming.feedback.notApplied", left), isError: false } });
      await refresh();
      return true;
    },
    discard: async ({ id }) => (await send(() => cleanup.discard(id))) !== undefined,
    async undo({ backupId }) { if (await send(() => cleanup.undo(backupId))) await refresh(); },
    async addRule(text, origin) {
      const known = new Set(state.peek().cleanup?.rules.map(({ id }) => id));
      const next = await send(() => cleanup.addRule(text.trim(), origin));
      return next?.rules.filter(({ id }) => !known.has(id)).at(-1);
    },
    updateRule: async ({ id }, text) => (await send(() => cleanup.updateRule(id, text.trim())))?.rules.find((rule) => rule.id === id),
    async removeRule({ id }) { await send(() => cleanup.removeRule(id)); },
    async lockChange({ removes }, kind, isOn) {
      let failure: Failure<MemoryErrorCode> | undefined;
      for (const entry of removes) {
        const result = await setLock(entry, kind, isOn);
        if (result.ok) continue;
        failure = result.failure;
        break;
      }
      await refresh();
      // The daemon marks the suggestion as locked, or frees it.
      await send(cleanup.read);
      if (failure) set({ cleanupNotice: { text: t("hub.memory.locks.error", memoryFailureText(failure)), isError: true } });
    },
  };
}
