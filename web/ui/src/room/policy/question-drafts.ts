/**
 * Keeps an unanswered question's picks and typed text while its bubble is off screen, so
 * leaving a room and coming back does not lose them.
 *
 * Port of Picky/HUD/Conversation/Bubbles/PickyQuestionDraftStore.swift: in memory, keyed by
 * extension-UI request id. Drafts are dropped once the question is answered or closed; the
 * capacity bounds requests that closed while their bubble was not on screen.
 */
import type { FormState } from "./question";

export interface QuestionDraft {
  /** The input/editor field. */
  text: string;
  /** An askUserQuestion form's picks and typed values. */
  form: FormState;
  /** The step an askUserQuestion form was on. */
  step: number;
}

export const QUESTION_DRAFT_CAPACITY = 32;

export class QuestionDraftStore {
  private readonly capacity: number;
  /** Insertion order is eviction order: updating a draft keeps its place. */
  private readonly drafts = new Map<string, QuestionDraft>();

  constructor(capacity: number = QUESTION_DRAFT_CAPACITY) {
    this.capacity = Math.max(1, capacity);
  }

  draft(requestId: string): QuestionDraft | undefined {
    return this.drafts.get(requestId);
  }

  setDraft(requestId: string, draft: QuestionDraft): void {
    const known = this.drafts.has(requestId);
    this.drafts.set(requestId, draft);
    if (known) return;
    while (this.drafts.size > this.capacity) {
      const oldest = this.drafts.keys().next().value;
      if (oldest === undefined) break;
      this.drafts.delete(oldest);
    }
  }

  removeDraft(requestId: string): void {
    this.drafts.delete(requestId);
  }
}

/** One store for the whole page, like the Mac's `.shared`. */
export const questionDrafts = new QuestionDraftStore();
