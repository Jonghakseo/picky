/** Which Pickle is selected, armed, or asked to open, for every window alike (`Picky/PickySessionViewModel.swift`). */
import type { CompletionNotice, UiState } from "./page/protocol";
import type { SelectionStore } from "./stores";

const MAX_NOTICES = 20;
const MAX_REMEMBERED_COMPLETIONS = 200;

export interface ActiveSession {
  id: string;
  updatedAt: string;
}

export class UiSelection {
  private selected: string | null = null;
  private explicit: boolean;
  private armed: UiState["armedTarget"] = null;
  private request: UiState["cardRequest"] = null;
  private lastOpened?: string;
  private notices: CompletionNotice[] = [];
  private readonly seenCompletions = new Set<string>();
  private revision = 0;

  constructor(private readonly store: SelectionStore) {
    this.selected = store.get() ?? null;
    this.explicit = this.selected !== null;
  }

  state(): UiState {
    return { selectedSessionId: this.selected, armedTarget: this.armed, cardRequest: this.request, notices: this.notices };
  }

  /**
   * Pickles joined or left the active ones. Not called for every update, or the default would jump between two that work at once.
   * A choice from an earlier run waits for the Host's complete list (`listed`) before it is given up:
   * until then a missing Pickle has only not arrived yet. An archived one is known to be gone.
   */
  sync(active: readonly ActiveSession[], options: { listed: boolean; archived: (sessionId: string) => boolean }): void {
    const isActive = (sessionId: string): boolean => active.some(({ id }) => id === sessionId);
    if (this.armed && !isActive(this.armed.sessionId)) this.armed = null;
    if (this.explicit && this.selected !== null) {
      if (isActive(this.selected) || (!options.listed && !options.archived(this.selected))) return;
      this.explicit = false;
      this.store.set(undefined);
    }
    this.selected = active.reduce<ActiveSession | undefined>((newest, session) => (newest && Date.parse(newest.updatedAt) >= Date.parse(session.updatedAt) ? newest : session), undefined)?.id ?? null;
  }

  select(sessionId: string): void {
    this.selected = sessionId;
    this.explicit = true;
    this.store.set(sessionId);
  }

  /** Also for a Pickle that has not arrived yet: the card opens when it does. */
  openCard(sessionId: string, options: { display?: string; active: boolean }): void {
    if (options.active) this.select(sessionId);
    this.lastOpened = sessionId;
    this.request = { action: "open", sessionId, ...(options.display ? { display: options.display } : {}), revision: ++this.revision };
  }

  /** Closes the card on that display and leaves the selection alone. */
  closeCard(sessionId: string, display?: string): void {
    this.request = { action: "close", sessionId, ...(display ? { display } : {}), revision: ++this.revision };
  }

  nextUnread(order: readonly string[], isUnread: (sessionId: string) => boolean): string | undefined {
    return order.find(isUnread) ?? order.find((sessionId) => sessionId === this.lastOpened) ?? order[0];
  }

  toggleArmed(sessionId: string, sticky: boolean): void {
    if (this.armed?.sessionId === sessionId && (!sticky || this.armed.sticky)) {
      this.armed = null;
      return;
    }
    this.armed = { sessionId, sticky, revision: ++this.revision };
    this.select(sessionId);
  }

  consumeArmed(revision: number): void {
    if (this.armed?.revision === revision && !this.armed.sticky) this.armed = null;
  }

  /** Once per completion, also when the Host announces it again after a reconnect. */
  addNotice(notice: CompletionNotice): void {
    if (this.seenCompletions.has(notice.completionId)) return;
    this.seenCompletions.add(notice.completionId);
    if (this.seenCompletions.size > MAX_REMEMBERED_COMPLETIONS) this.seenCompletions.delete(this.seenCompletions.values().next().value!);
    this.notices = [...this.notices, notice].slice(-MAX_NOTICES);
  }

  dismissNotice(completionId: string): void {
    this.notices = this.notices.filter((notice) => notice.completionId !== completionId);
  }
}
