import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { logAgentd } from "../local-log.js";
import { dropExpectedInputs, retargetExpectedInput, syncedQueueEdit, type ExpectedInputDelivery } from "./pi-expected-input-sync.js";
import type { PiPromptQueue, PiQueueSnapshot } from "./pi-prompt-queue.js";
import { movePiFollowUpToSteering, removePiQueuedMessage, replacePiQueuedFollowUpText, type PiQueueKind } from "./pi-queue-mutation.js";

interface PiQueueEditorDeps {
  sessionId: string;
  session(): AgentSession;
  expectedInputs: ExpectedInputDelivery[];
  held: PiPromptQueue;
  piQueues(): PiQueueSnapshot;
  onChanged(): void;
  /** Hands held steering to the running turn now, when there is one. */
  deliverHeldSteering(): void;
}

/**
 * Per-item edits on the queue Picky shows. A position addresses the combined snapshot: Pi's own entries first, then the
 * prompts Picky still holds for a compaction or a plugin reload. Both have to be editable, or a message the user deleted
 * stays listed and is sent anyway.
 */
export class PiQueueEditor {
  constructor(private readonly deps: PiQueueEditorDeps) {}

  remove(kind: PiQueueKind, index: number): boolean {
    const { text, heldIndex } = this.resolve(kind, index);
    if (heldIndex !== undefined) return this.changed(this.deps.held.removeHeld(kind, heldIndex));
    return syncedQueueEdit(this.deps.expectedInputs, text, () => removePiQueuedMessage(this.deps.session(), kind, index, this.deps.onChanged), (list, removed) => dropExpectedInputs(list, [removed], kind));
  }

  replaceFollowUp(index: number, text: string): boolean {
    const { text: previous, heldIndex } = this.resolve("followUp", index);
    if (heldIndex !== undefined) return this.changed(this.deps.held.replaceHeldFollowUp(heldIndex, text));
    return syncedQueueEdit(this.deps.expectedInputs, previous, () => replacePiQueuedFollowUpText(this.deps.session(), index, text, this.deps.onChanged), (list, replaced) => retargetExpectedInput(list, replaced, "followUp", { text }));
  }

  promoteFollowUp(index: number): boolean {
    const { text, heldIndex } = this.resolve("followUp", index);
    if (heldIndex !== undefined) {
      if (!this.changed(this.deps.held.promoteHeldFollowUp(heldIndex))) return false;
      this.deps.deliverHeldSteering();
      return true;
    }
    return syncedQueueEdit(this.deps.expectedInputs, text, () => movePiFollowUpToSteering(this.deps.session(), index, this.deps.onChanged), (list, moved) => retargetExpectedInput(list, moved, "followUp", { queueKind: "steering" }));
  }

  handoff(kind: PiQueueKind, index: number): Promise<void> | undefined {
    const { heldIndex } = this.resolve(kind, index);
    return heldIndex === undefined ? undefined : this.deps.held.heldHandoff(kind, heldIndex);
  }

  /** Takes a prompt Picky held back out of Pi's queue. False when Pi no longer has it there. */
  withdraw(kind: PiQueueKind, piText: string, rawText: string): boolean {
    const index = this.deps.piQueues()[kind].lastIndexOf(piText);
    if (index < 0) return false;
    try {
      if (!removePiQueuedMessage(this.deps.session(), kind, index, this.deps.onChanged)) return false;
      dropExpectedInputs(this.deps.expectedInputs, [rawText], kind);
      return true;
    } catch (error) {
      logAgentd("handed-over prompt could not be withdrawn", { sessionId: this.deps.sessionId, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  private resolve(kind: PiQueueKind, index: number): { text?: string; heldIndex?: number } {
    const queue = this.deps.piQueues()[kind];
    return index >= queue.length ? { heldIndex: index - queue.length } : { text: queue[index] };
  }

  private changed(applied: boolean): boolean {
    if (applied) this.deps.onChanged();
    return applied;
  }
}
