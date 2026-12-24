/**
 * A recorded turn played on a clock: the inputs of a scenario of contracts/voice/turn/ go through client-core's own turn, and what it
 * publishes for the display is what the page draws. The world around it (voice, delivery) answers as the scenario's player does.
 */
import type { PointerTarget } from "@picky/client-core/interaction/interaction-state";
import { composeTurn, viewTurn, type TurnView } from "@picky/client-core/interaction/turn-composition";
import { initialTurnState, type TurnEffect, type TurnInput, type TurnState, type TurnTimer } from "@picky/client-core/interaction/turn-state";
import type { TurnScenario } from "@picky/client-core/interaction/scenario/turn-player";
import { overlayState, type OverlayState } from "@picky/client-core/voice/overlay-state";

declare const __TURNS__: readonly TurnScenario[];

/** What the scenarios' drawings and points were captured on. */
export const DISPLAY = { width: 800, height: 600 };

const NOTICES: Readonly<Record<string, string>> = { preparingResponse: "응답을 준비하고 있어요." };

export class RecordedTurn {
  private state: TurnState;
  private view: TurnView;
  private now = 0;
  private ids = 0;
  private speech?: string;
  private pointer?: PointerTarget;
  private timers: { readonly due: number; readonly timer: TurnTimer }[] = [];
  private steps: TurnScenario["steps"];

  constructor(name: string, extra: TurnScenario["steps"] = []) {
    const scenario = __TURNS__.find((one) => one.name === name);
    if (!scenario) throw new Error(`no recorded turn ${name}`);
    this.steps = [...scenario.steps, ...extra];
    this.state = initialTurnState({ isEnabled: true, isIncremental: scenario.world?.isIncremental ?? false, isSystemVoice: false });
    this.view = viewTurn(this.state);
  }

  /** What the display shows at `now`. Time only goes forward. */
  at(now: number): OverlayState & { readonly isStreaming: boolean; readonly isWaiting: boolean; readonly isNarrated: boolean } {
    for (;;) {
      const [timer] = [...this.timers].sort((a, b) => a.due - b.due);
      const [step] = this.steps;
      const due = Math.min(timer?.due ?? Infinity, step?.at ?? Infinity);
      if (due > now) break;
      this.now = Math.max(this.now, due);
      if (timer?.due === due) {
        this.timers = this.timers.filter((one) => one !== timer);
        this.apply({ type: "timerFired", timer: timer.timer });
      } else {
        this.steps = this.steps.slice(1);
        this.input(step.input);
      }
    }
    this.now = now;
    const { projection } = this.view;
    const isStreaming = projection.latestDisplayText !== undefined && (projection.state.activeVisualNarrationIdentity !== undefined || projection.state.streamedResponseText !== undefined);
    return {
      ...overlayState(this.view, this.pointer, { id: "main", frame: { x: 0, y: 0, ...DISPLAY } } as Parameters<typeof overlayState>[2], true),
      isStreaming, isWaiting: projection.isWaitingForCursorResponse, isNarrated: projection.state.activeVisualNarrationIdentity !== undefined,
    };
  }

  report(type: "parked" | "returned", pointerID: string): void {
    this.apply({ type: type === "parked" ? "pointerParked" : "pointerReturned", pointerID });
  }

  private input(input: TurnScenario["steps"][number]["input"]): void {
    if (input.type === "wait" || input.type === "stopAnswer") return;
    if (input.type !== "voiceEnds") return this.apply(input);
    const speechID = this.speech;
    this.speech = undefined;
    if (speechID !== undefined) this.apply({ type: "speechEnded", speechID, didFinish: true });
  }

  private apply(input: TurnInput): void {
    const { state, effects } = composeTurn(this.state, input, { now: this.now, makeID: () => `id-${(this.ids += 1)}`, notice: (notice) => NOTICES[String(notice)] ?? String(notice) });
    this.state = state;
    for (const effect of effects) this.run(effect);
    this.view = viewTurn(this.state);
  }

  private run(effect: TurnEffect): void {
    if (effect.type === "startTimer") this.timers.push({ due: this.now + effect.delay, timer: effect.timer });
    else if (effect.type === "speak") {
      this.speech = effect.speechID;
      this.apply({ type: "speechStarted", speechID: effect.speechID });
    } else if (effect.type === "stopSpeaking") this.speech = undefined;
    else if (effect.type === "startPointer") this.pointer = effect.target;
    else if (effect.type === "changePointer" && this.pointer) this.pointer = { ...this.pointer, returnsToCursor: effect.returnsToCursor ?? this.pointer.returnsToCursor, parksAtTarget: effect.parksAtTarget ?? this.pointer.parksAtTarget };
    else if (effect.type === "clearPointer") this.pointer = undefined;
    else if (effect.type === "captureVoiceContext") this.apply({ type: "voiceContextCaptured", inputID: effect.inputID, context: { id: `context-${effect.inputID}`, hasScreenshots: true } });
  }
}
