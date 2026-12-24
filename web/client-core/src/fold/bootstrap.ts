/**
 * Which completed bootstraps may remove sessions. A port of `Picky/Sessions/Projection/PickyProjectionBootstrapTracker.swift`:
 * a completion counts once, for the current registration, at the one epoch its snapshots carried; a partial one removes nothing;
 * a lost connection ends its bootstrap and keeps every session until a later completion says it is gone.
 */
export type CompletionOutcome = "discard" | "partial" | "complete";

export class BootstrapTracker {
  private current?: { id: string; epoch?: string; mixed: boolean; completed: boolean };

  begin(id: string): void {
    this.current = { id, mixed: false, completed: false };
  }

  end(): void {
    this.current = undefined;
  }

  noteSnapshot(epoch: string): void {
    const current = this.current;
    if (!current) return;
    if (current.epoch !== undefined && current.epoch !== epoch) current.mixed = true;
    else current.epoch = epoch;
  }

  complete(frame: { bootstrapId: string; epoch: string; partial: boolean }): CompletionOutcome {
    const current = this.current;
    if (!current || current.id !== frame.bootstrapId || current.mixed || current.completed) return "discard";
    if (current.epoch !== undefined && current.epoch !== frame.epoch) return "discard";
    current.completed = true;
    return frame.partial ? "partial" : "complete";
  }
}
