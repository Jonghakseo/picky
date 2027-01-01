/**
 * Editing a queued or scheduled message in the composer without losing what was being written.
 *
 * Swift source: `PickyComposerScheduledModel` (Picky/HUD/Conversation/PickyComposerScheduledModel.swift): `beginEdit` keeps the
 * draft from before the edit, cancel and save give it back, and `reconcile` ends an edit whose row is gone. The files of the
 * draft and of the edit are kept apart by the composer's chips (`Attachment.forEdit`, composer/attachments.tsx).
 */
import type { PickyAgentSession } from "../../../../src/protocol";
import { draftAfterFailedSend } from "./submit";

export type EditTarget = { kind: "queue"; itemId: string } | { kind: "scheduled"; scheduledId: string };

export interface EditInProgress<Target extends EditTarget = EditTarget> {
  target: Target;
  /** The composer's text before the first edit began. */
  restoredDraft: string;
  /** A save got no answer, so the message may have gone out with this edit. */
  unconfirmed?: boolean;
}

/**
 * Starting an edit. Switching to another row mid-edit keeps the original draft, not the text of the row being abandoned.
 */
export function beginEdit<Target extends EditTarget>(current: EditInProgress | null, target: Target, currentDraft: string): EditInProgress<Target> {
  return { target, restoredDraft: current?.restoredDraft ?? currentDraft };
}

/**
 * The composer's text once the message being edited went out before the edit was saved. Words the edit did not change were
 * sent, so they go: sending them again would repeat the message. Changed words stay, above the draft from before the edit.
 * `unsent`: something of the edit did not go out. After a save without an answer nobody knows, so everything stays.
 */
export function draftAfterSentDuringEdit(
  edit: EditInProgress<EditTarget & { text: string }>,
  text: string,
  addedFiles: number,
): { draft: string; unsent: boolean } {
  const typed = text.trim();
  const changed = typed.length > 0 && (edit.unconfirmed === true || typed !== edit.target.text.trim());
  return { draft: changed ? draftAfterFailedSend(edit.restoredDraft, text) : edit.restoredDraft, unsent: changed || addedFiles > 0 };
}

/** Whether the row being edited is still in the Pickle's queue or scheduled messages. */
export function editedRowExists(
  target: EditTarget,
  session: Pick<PickyAgentSession, "queuedFollowUps" | "scheduledMessages" | "heldInputs"> | undefined,
): boolean {
  // Nothing is known until the first snapshot: an edit never ends for lack of data.
  if (!session) return true;
  // A held message is edited through the same queue command as a queued follow-up.
  if (target.kind === "queue") {
    return [...(session.queuedFollowUps ?? []), ...(session.heldInputs ?? [])].some((item) => item.id === target.itemId);
  }
  return (session.scheduledMessages ?? []).some((message) => message.id === target.scheduledId);
}
