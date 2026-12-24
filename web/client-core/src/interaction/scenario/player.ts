/** Plays the scenarios of `contracts/voice/` through the TypeScript machines. */
import type { InteractionTransition } from "../interaction-reducer";
import { reduceInteraction } from "../interaction-reducer";
import type { InteractionState } from "../interaction-state";
import type { VoiceTransition } from "../voice-machine";
import { INITIAL_VOICE_STATE, reduceVoice } from "../voice-machine";
import { decodeCorrelation, decodeInteractionEvent, decodeInteractionState, decodeVoiceEvent } from "./codec";
import type { ScenarioRecord } from "./record";

type Encoded = Record<string, unknown>;

export interface ScenarioStep {
  readonly at: number;
  readonly id?: string;
  readonly correlation?: Encoded;
  readonly event: Encoded;
  readonly expect?: ScenarioRecord;
  readonly orderedEffects?: boolean;
}

export interface Scenario {
  readonly name: string;
  readonly machine: "interaction" | "cursor";
  /** The state to start from, as Swift encodes it. Absent: the machine's initial one. */
  readonly initial?: Encoded;
  readonly record?: "drawings";
  readonly steps: readonly ScenarioStep[];
}

/**
 * Scenario time zero on the clock both implementations use: 2027-01-15T08:00:00Z in seconds since 2001, which is how Swift stores a
 * date. Counting from the same instant gives the same rounding.
 */
const START = 1_800_000_000 - 978_307_200;

export function clock(seconds: number): number {
  return START + seconds;
}

export class InteractionPlayer {
  state: InteractionState;
  private revealTimers = 0;

  constructor(initial?: Encoded) {
    this.state = decodeInteractionState(initial, clock);
  }

  play({ at, id = "", event, correlation }: ScenarioStep): InteractionTransition {
    const envelope = { id, occurredAt: clock(at), event: decodeInteractionEvent(event), correlation: decodeCorrelation(correlation) };
    const transition = reduceInteraction(this.state, envelope, () => `reveal-${(this.revealTimers += 1)}`);
    this.state = transition.state;
    return transition;
  }
}

export function playInteraction({ initial, steps }: Pick<Scenario, "initial" | "steps">): InteractionTransition[] {
  const player = new InteractionPlayer(initial);
  return steps.map((step) => player.play(step));
}

export function playCursor({ steps }: Pick<Scenario, "steps">): VoiceTransition[] {
  let state = INITIAL_VOICE_STATE;
  return steps.map(({ at, event }) => {
    const transition = reduceVoice(state, decodeVoiceEvent(event, clock(at)));
    ({ state } = transition);
    return transition;
  });
}
