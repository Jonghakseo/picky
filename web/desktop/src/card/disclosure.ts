/** Whether a Pickle's plan is unfolded, for as long as the page lives (Picky/HUD/Conversation/PickySessionDisclosureState.swift). */
import { signal, type Signal } from "@preact/signals";
import type { PlanFold } from "@ui/room/contract";

const folds = new Map<string, Signal<boolean>>();
const wasComplete = new Map<string, boolean>();

function foldOf(sessionId: string): Signal<boolean> {
  const held = folds.get(sessionId) ?? signal(false);
  folds.set(sessionId, held);
  return held;
}

export const planFold = (sessionId: string): PlanFold => ({ isOpen: () => foldOf(sessionId).value, set: (isOpen) => { foldOf(sessionId).value = isOpen; } });

/**
 * `reconcileTodoProgress`, for every Pickle of the dock, so also while no card is open: a plan that ends folds once, and one that starts
 * again or goes away starts folded. `isComplete` is undefined without a plan.
 */
export function followPlan(sessionId: string, isComplete: boolean | undefined): void {
  const before = wasComplete.get(sessionId);
  if (isComplete === undefined) wasComplete.delete(sessionId);
  else wasComplete.set(sessionId, isComplete);
  if (isComplete === undefined || (before === true && !isComplete) || (isComplete && before !== true)) foldOf(sessionId).value = false;
}
