/**
 * Shell-style history for the composer: the arrow keys recall messages the person already sent.
 *
 * Source: Picky/HUD/Conversation/PickyComposerHistoryNavigationPolicy.swift. Up on an empty draft
 * recalls the newest sent message and keeps walking back; down walks forward and finally restores
 * the draft that was there before the first recall. Editing a recalled message ends browsing, and
 * inside a multi-line recall the arrows move the caret until it reaches the first (up) or last
 * (down) line. `null` means the key is not consumed and the text field handles it.
 */
import type { PickySessionMessage } from "../../../../src/protocol";

export type HistoryDirection = "older" | "newer";

/** Where the composer is while browsing. `stashedDraft` is what was typed before the first recall. */
export interface HistoryPosition {
  index: number;
  stashedDraft: string;
}

export interface HistoryStep {
  draft: string;
  position: HistoryPosition | null;
}

/** The messages the person sent, oldest first (`PickyComposerMessageContext.submittedUserMessages`). */
export function submittedUserTexts(messages: readonly PickySessionMessage[] | undefined): string[] {
  const texts: string[] = [];
  for (const message of messages ?? []) {
    if (message.kind !== "user_text") continue;
    const text = message.text;
    if (typeof text === "string" && text.trim().length > 0) texts.push(text);
  }
  return texts;
}

export function stepHistory(
  direction: HistoryDirection,
  history: readonly string[],
  draft: string,
  caret: number | undefined,
  position: HistoryPosition | null,
): HistoryStep | null {
  // Browsing only holds while the draft is still exactly the recalled message.
  const browsing = position && history[position.index] === draft ? position : null;

  if (direction === "older") {
    if (!browsing) {
      if (draft.trim().length > 0 || history.length === 0) return null;
      const newest = history.length - 1;
      return { draft: history[newest] as string, position: { index: newest, stashedDraft: draft } };
    }
    if (browsing.index <= 0 || !caretOnFirstLine(draft, caret)) return null;
    const older = browsing.index - 1;
    return { draft: history[older] as string, position: { index: older, stashedDraft: browsing.stashedDraft } };
  }

  if (!browsing || !caretOnLastLine(draft, caret)) return null;
  const newer = browsing.index + 1;
  if (newer >= history.length) return { draft: browsing.stashedDraft, position: null };
  return { draft: history[newer] as string, position: { index: newer, stashedDraft: browsing.stashedDraft } };
}

function clampedCaret(text: string, caret: number | undefined): number {
  return Math.min(Math.max(caret ?? text.length, 0), text.length);
}

function caretOnFirstLine(text: string, caret: number | undefined): boolean {
  return !text.slice(0, clampedCaret(text, caret)).includes("\n");
}

function caretOnLastLine(text: string, caret: number | undefined): boolean {
  return !text.slice(clampedCaret(text, caret)).includes("\n");
}
