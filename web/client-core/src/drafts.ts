import type { DraftState } from "./page/protocol";
import type { DraftStore } from "./stores";

export const MAIN_DRAFT_ID = "main";
const EMPTY_DRAFT: DraftState = { text: "", attachments: [], replyTo: null, editorRevision: 0 };

/** Every draft and who may change it: a page through `draft.set`, and what puts text in the box or takes it out again. */
export class Drafts {
  /** The main conversation's outlives its page, but not Picky, as on the Mac (P12-216). */
  private main = EMPTY_DRAFT;

  constructor(private readonly store: DraftStore, private readonly onChanged: (draftId: string) => void) {
    store.delete(MAIN_DRAFT_ID);
  }

  get(draftId: string): DraftState {
    if (draftId === MAIN_DRAFT_ID) return this.main;
    return this.store.get(draftId) ?? EMPTY_DRAFT;
  }

  set(draftId: string, draft: DraftState): void {
    if (draftId === MAIN_DRAFT_ID) this.main = draft;
    else this.store.set(draftId, draft);
    this.onChanged(draftId);
  }

  ids(): string[] {
    return this.store.ids();
  }

  delete(draftId: string): void {
    this.store.delete(draftId);
    this.onChanged(draftId);
  }

  replaceText(draftId: string, text: string): void {
    const held = this.get(draftId);
    if (held.text !== text) this.set(draftId, { ...held, text, editorRevision: held.editorRevision + 1 });
  }

  /** Joins what the user already wrote after a blank line, or fills an empty box (P22-100). */
  append(draftId: string, text: string): void {
    const incoming = text.trim();
    const held = this.get(draftId).text;
    if (incoming !== "") this.replaceText(draftId, held.trim() === "" ? incoming : `${held}\n\n${incoming}`);
  }

  /** Takes text that `append` added out again. Text the user changed since then stays (P22-102). */
  removeTrailing(draftId: string, text: string): void {
    const held = this.get(draftId).text.trim();
    if (text !== "" && held.endsWith(text)) this.replaceText(draftId, held.slice(0, held.length - text.length).trim());
  }
}
