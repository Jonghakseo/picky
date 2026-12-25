/** What pages read of the main agent besides its conversation: the card beside the pointer, and the models its Tasks run on. */
import type { EventEnvelope, PickyMainActivity } from "@src/protocol";

/**
 * The lines of the card beside the pointer, oldest first. `lingering`: the turn is over and the card stays beside the reply for a
 * moment; it does not keep the stop pill. `fading`: it fades out over 0.25 s (ease-out). A card that leaves without fading is gone at once.
 */
export interface MainActivityCard {
  activities: readonly PickyMainActivity[];
  phase: "live" | "lingering" | "fading";
}

export type AutomaticTaskModels = NonNullable<Extract<EventEnvelope, { type: "mainTaskModelPresets" }>["automatic"]>;

export interface MainAgentCommands {
  /** What each Task level runs on while nothing is chosen for it. Null while the daemon has no main model to derive it from. */
  "main.taskModels": { args: Record<string, never>; result: { automatic: AutomaticTaskModels | null } };
}
