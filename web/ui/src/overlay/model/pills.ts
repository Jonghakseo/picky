/** The stop pill at the top of the screen: `PickyMainCancelPillPolicy` and the timing of its panel manager, as one pure machine. */
import { TIMES } from "../pending-tokens";

export type StopLook = "rest" | "hover" | "armed" | "stopped";

export interface StopPillState {
  readonly look: StopLook;
  /** A stop is on its way to the Host. */
  readonly isStopping: boolean;
  readonly armedUntil?: number;
  readonly stoppedUntil?: number;
  readonly dismissedUntil?: number;
}

export const INITIAL_STOP_PILL: StopPillState = { look: "rest", isStopping: false };

export type StopPillEvent =
  | { readonly type: "hover"; readonly isOver: boolean }
  /** A key repeat is not a press. */
  | { readonly type: "escape"; readonly isRepeat: boolean }
  | { readonly type: "press" }
  | { readonly type: "answer"; readonly didStop: boolean }
  | { readonly type: "dismissReply" }
  /** A turn runs (again). */
  | { readonly type: "turnStarted" }
  | { readonly type: "tick" };

export interface StopPillStep {
  readonly state: StopPillState;
  /** `stop`: ask the Host once and answer with `answer`. `leave`: nothing is left to confirm. */
  readonly effect?: "stop" | "dismissReply" | "leave";
}

const stop = (state: StopPillState): StopPillStep => ({ state: { ...state, isStopping: true, armedUntil: undefined }, effect: "stop" });

export function stepStopPill(state: StopPillState, event: StopPillEvent, now: number): StopPillStep {
  const isBusy = state.look === "stopped" || state.isStopping;
  switch (event.type) {
    case "hover":
      return state.look === "rest" || state.look === "hover" ? { state: { ...state, look: event.isOver ? "hover" : "rest" } } : { state };
    case "escape":
      if (event.isRepeat || isBusy) return { state };
      // The armed look stays until the Host has answered: "stopped" is only said when it is true.
      return state.look === "armed" ? stop(state) : { state: { ...state, look: "armed", armedUntil: now + TIMES.escapeWindow } };
    case "press":
      return isBusy ? { state } : stop(state);
    case "answer":
      if (!state.isStopping) return { state };
      return { state: event.didStop ? { ...state, look: "stopped", isStopping: false, stoppedUntil: now + TIMES.stopConfirmation } : { ...state, look: "rest", isStopping: false } };
    case "dismissReply":
      return isBusy ? { state } : { state: { ...state, dismissedUntil: now + TIMES.stopConfirmation }, effect: "dismissReply" };
    case "turnStarted":
      return { state: state.look === "stopped" ? INITIAL_STOP_PILL : state };
    case "tick": {
      if (state.stoppedUntil !== undefined && now >= state.stoppedUntil) return { state: { ...state, stoppedUntil: undefined }, effect: "leave" };
      const isArmed = state.look === "armed" && (state.armedUntil === undefined || now < state.armedUntil);
      const next = { ...state, look: state.look === "armed" && !isArmed ? "rest" as const : state.look, armedUntil: isArmed ? state.armedUntil : undefined, dismissedUntil: state.dismissedUntil !== undefined && now >= state.dismissedUntil ? undefined : state.dismissedUntil };
      return { state: next };
    }
  }
}

/** The control beside "Stop" that closes the reply while the work goes on. */
export type ReplyControl = "available" | "dismissed" | "hidden";

export function replyControl({ look, dismissedUntil }: StopPillState, isReplyDismissed: boolean): ReplyControl {
  if (look === "stopped") return "hidden";
  if (dismissedUntil !== undefined) return "dismissed";
  return isReplyDismissed ? "hidden" : "available";
}
