/** `PickyInteractionCoordinator` and `PickyInteractionRuntime`: one event at a time, in the order they were accepted. */
import type { InteractionCorrelation, InteractionEffect, InteractionEnvelope, InteractionEvent, InteractionJournalRecord } from "./interaction-event";
import type { InteractionProjection } from "./interaction-projection";
import { projectInteraction } from "./interaction-projection";
import { reduceInteraction } from "./interaction-reducer";
import type { InteractionState } from "./interaction-state";
import { INITIAL_INTERACTION_STATE } from "./interaction-state";

/** One applied event with the states around it, for diagnostics. It holds what the user wrote; redact before it leaves the process. */
export interface InteractionTrace {
  readonly envelope: InteractionEnvelope;
  readonly previousState: InteractionState;
  readonly state: InteractionState;
  readonly sequence: number;
  readonly journal: readonly InteractionJournalRecord[];
}

export interface InteractionCoordinatorOptions {
  /** Seconds, on the clock the timers of the effects run on. */
  readonly now: () => number;
  readonly makeID: () => string;
  /** The new projection, before the effects of its event run. */
  readonly publish: (projection: InteractionProjection, sequence: number) => void;
  /** Runs one event's effects. What it accepts meanwhile waits for its turn. */
  readonly run: (effects: readonly InteractionEffect[]) => void;
  readonly trace?: (trace: InteractionTrace) => void;
}

interface QueuedEvent {
  readonly event: InteractionEvent;
  readonly correlation: InteractionCorrelation;
  readonly inTurn?: () => void;
}

export class InteractionCoordinator {
  private state = INITIAL_INTERACTION_STATE;
  private readonly queue: QueuedEvent[] = [];
  private isDraining = false;
  private sequence = 0;

  constructor(private readonly options: InteractionCoordinatorOptions) {}

  get projection(): InteractionProjection {
    return projectInteraction(this.state);
  }

  /**
   * Applies the event, or queues it when one is being applied. `inTurn` runs after this event's projection and effects and before the
   * next event's: the place to write over something an event still waiting ahead would replace.
   * Swift applies events after the caller's turn on the main actor; here an idle coordinator applies them before `accept` returns.
   */
  accept(event: InteractionEvent, correlation: InteractionCorrelation = { source: "unknown" }, inTurn?: () => void): void {
    this.queue.push({ event, correlation, inTurn });
    if (this.isDraining) return;
    this.isDraining = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) this.apply(next);
    } finally {
      this.isDraining = false;
    }
  }

  private apply({ event, correlation, inTurn }: QueuedEvent): void {
    const { now, makeID, publish, run, trace } = this.options;
    const envelope = { id: makeID(), occurredAt: now(), event, correlation };
    const previousState = this.state;
    const { state, effects, journal } = reduceInteraction(previousState, envelope, makeID);
    this.state = state;
    this.sequence += 1;
    publish(projectInteraction(state), this.sequence);
    trace?.({ envelope, previousState, state, sequence: this.sequence, journal });
    run(effects);
    inTurn?.();
  }
}
