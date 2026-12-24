/**
 * Plays the scenarios of the composed turn (`contracts/voice/turn/`) in a small made-up world: timers fire when
 * their time comes, and a voice starts what it is given and speaks until the scenario ends it. By default the capture and the
 * daemon answer at once, as the fakes of the Swift tests do.
 */
import { composeTurn, viewTurn } from "../turn-composition";
import type { TurnContext, TurnEffect, TurnInput, TurnState, TurnTimer } from "../turn-state";
import { initialTurnState } from "../turn-state";
import type { ScenarioRecord } from "./record";

export interface TurnWorld {
  readonly isSpeechEnabled?: boolean;
  readonly isIncremental?: boolean;
  /** The voice refuses to start. */
  readonly refusesSpeech?: boolean;
  /** The capture answers only when the scenario says so. */
  readonly holdsCapture?: boolean;
  readonly holdsDelivery?: boolean;
  /** What the daemon's receipt says. */
  readonly receipt?: string;
}

/** The scenario's own words besides the inputs: the voice ends, the daemon answers the oldest open stop, or nothing but time passes. */
type WorldInput = { readonly type: "voiceEnds" } | { readonly type: "stopAnswer"; readonly isAccepted: boolean } | { readonly type: "wait" };

export interface TurnScenario {
  readonly name: string;
  /** The test of `CompanionManager` it was read from. */
  readonly swiftTest: string;
  readonly world?: TurnWorld;
  readonly steps: readonly { readonly at: number; readonly input: TurnInput | WorldInput; readonly expect?: ScenarioRecord }[];
}

class World {
  state: TurnState;
  private now = 0;
  private ids = 0;
  private playing?: string;
  private timers: { readonly due: number; readonly timer: TurnTimer }[] = [];
  private readonly stops: string[] = [];
  readonly spoken: string[] = [];
  readonly sent: string[] = [];
  silenced = 0;
  pointer?: { id: string; returns: boolean; parks: boolean };

  constructor(private readonly world: TurnWorld) {
    this.state = initialTurnState({ isEnabled: world.isSpeechEnabled ?? true, isIncremental: world.isIncremental ?? false, isSystemVoice: false });
  }

  step(at: number, input: TurnInput | WorldInput): void {
    this.passTime(at);
    if (input.type === "wait") return;
    if (input.type === "voiceEnds") {
      const speechID = this.playing;
      this.playing = undefined;
      if (speechID !== undefined) this.apply({ type: "speechEnded", speechID, didFinish: true });
    } else if (input.type === "stopAnswer") this.apply({ type: "stopAnswered", token: this.stops.shift() ?? "", isAccepted: input.isAccepted });
    else this.apply(input);
  }

  private passTime(until: number): void {
    for (;;) {
      const [next] = this.timers.filter(({ due }) => due <= until).sort((left, right) => left.due - right.due);
      if (!next) break;
      this.timers = this.timers.filter((timer) => timer !== next);
      this.now = Math.max(this.now, next.due);
      this.apply({ type: "timerFired", timer: next.timer });
    }
    this.now = until;
  }

  private apply(input: TurnInput): void {
    const transition = composeTurn(this.state, input, { now: this.now, makeID: () => `id-${(this.ids += 1)}`, notice: (notice) => `[${notice}]` });
    this.state = transition.state;
    for (const effect of transition.effects) this.run(effect);
  }

  private run(effect: TurnEffect): void {
    const { pointer } = this;
    if (effect.type === "startTimer") this.timers.push({ due: this.now + effect.delay, timer: effect.timer });
    else if (effect.type === "speak") this.speak(effect.speechID, effect.text);
    else if (effect.type === "stopSpeaking") {
      if (this.playing !== undefined) this.silenced += 1;
      this.playing = undefined;
    } else if (effect.type === "startPointer") this.pointer = { id: effect.target.id, returns: effect.target.returnsToCursor, parks: effect.target.parksAtTarget };
    else if (effect.type === "changePointer" && pointer) this.pointer = { id: pointer.id, returns: effect.returnsToCursor ?? pointer.returns, parks: effect.parksAtTarget ?? pointer.parks };
    else if (effect.type === "clearPointer") this.pointer = undefined;
    else this.deliver(effect);
  }

  private speak(speechID: string, text: string): void {
    if (this.world.refusesSpeech) return this.apply({ type: "speechEnded", speechID, didFinish: false });
    this.spoken.push(text);
    this.playing = speechID;
    this.apply({ type: "speechStarted", speechID });
  }

  private deliver(effect: TurnEffect): void {
    const context = (inputID: string): TurnContext => ({ id: `context-${inputID}`, hasScreenshots: true });
    const { holdsCapture, holdsDelivery, receipt = "" } = this.world;
    if (effect.type === "abortTurn") {
      this.stops.push(effect.token);
      this.sent.push(effect.sessionID === undefined ? "abort main" : `abort main and ${effect.sessionID}`);
    } else if (effect.type === "disarmTarget") this.sent.push(effect.revision === undefined ? `disarm ${effect.sessionID}` : `disarm ${effect.sessionID} at ${effect.revision}`);
    else if (effect.type === "captureVoiceContext" && !holdsCapture) this.apply({ type: "voiceContextCaptured", inputID: effect.inputID, context: context(effect.inputID) });
    else if (effect.type === "captureTextContext" && !holdsCapture) this.apply({ type: "textContextCaptured", inputID: effect.inputID, context: context(effect.inputID) });
    else if (effect.type === "submitText") {
      this.sent.push(`main: ${effect.text}`);
      if (!holdsDelivery) this.apply({ type: "textDelivered", inputID: effect.inputID, contextID: effect.context.id });
    } else if (effect.type === "submitPickleText") this.sent.push(`${effect.sessionID}: typed`);
    else if (effect.type === "submitVoice" || effect.type === "submitVoiceToPickle") {
      const isMain = effect.type === "submitVoice";
      this.sent.push(isMain ? `main: ${effect.transcript}` : `${effect.sessionID} (${effect.mode}): ${effect.transcript}`);
      const sessionID = isMain ? "main-session" : effect.sessionID;
      if (!holdsDelivery) this.apply({ type: "voiceDelivered", inputID: effect.inputID, contextID: effect.context.id, sessionID, message: receipt });
    }
  }

  record(): ScenarioRecord {
    const { cursor, promptBubble, bubble, isTurnInFlight, projection } = viewTurn(this.state);
    return {
      cursor,
      prompt: promptBubble.type === "recognized" ? promptBubble.text : null,
      bubble: bubble.text ?? null,
      bubbleIdentity: bubble.identity ?? null,
      isTurnInFlight,
      waitsAtCursor: projection.isWaitingForCursorResponse,
      drawings: projection.agentAnnotations.map(({ id }) => id),
      hasStep: projection.state.activeVisualNarrationIdentity !== undefined,
      isStreaming: projection.state.streamedResponseText !== undefined,
      spoken: [...this.spoken],
      silenced: this.silenced,
      isSounding: this.playing !== undefined,
      sent: [...this.sent],
      input: this.state.inputID ?? null,
      target: this.state.utteranceSessionID ?? null,
      inputs: [...this.state.targets.keys()],
      pointer: this.pointer ?? null,
      reveals: this.timers.filter(({ timer }) => timer.kind === "drawingReveal").map(({ due }) => Math.round((due - this.now) * 1e6) / 1e6),
    };
  }
}

/** The record after each step. */
export function playTurn({ world = {}, steps }: TurnScenario): ScenarioRecord[] {
  const player = new World(world);
  return steps.map(({ at, input }) => {
    player.step(at, input);
    return player.record();
  });
}
