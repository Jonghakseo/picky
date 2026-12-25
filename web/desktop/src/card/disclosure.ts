/** Whether a Pickle's plan is unfolded, on every display alike (Picky/HUD/Conversation/PickySessionDisclosureState.swift). */
import type { PlanFold } from "@ui/room/contract";
import { foldsPlan } from "../../../client-core/src/page/protocol-cards";
import type { PageSource } from "../page/source";
import { memoryOf } from "./memory";

export function planFold(source: PageSource, sessionId: string): PlanFold {
  const { planOpen, keep } = memoryOf(source, sessionId);
  return { isOpen: () => planOpen.value, set: (isOpen) => keep({ planOpen: isOpen }) };
}

/** client-core folds it too; here in the same frame as the plan that ended. */
export function followPlan(source: PageSource, plans: Map<string, boolean>, sessionId: string, isComplete: boolean | undefined): void {
  const folds = foldsPlan(plans.get(sessionId), isComplete);
  if (isComplete === undefined) plans.delete(sessionId);
  else plans.set(sessionId, isComplete);
  const { planOpen } = memoryOf(source, sessionId);
  if (folds && planOpen.peek()) planOpen.value = false;
}
