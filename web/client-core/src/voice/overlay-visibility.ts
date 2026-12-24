/**
 * Whether Picky's cursor is up: `PickyOverlayVisibilityController` and its policy. It is up while anything holds it. For a user who turned the
 * cursor off, the turn holds it and it leaves with the turn; what the turn leaves behind, such as drawings, gets one more second.
 */
import type { OverlayPhase, OverlayReason } from "../interaction/interaction-state";
import type { Clock } from "./ports";

const IN_FLIGHT: ReadonlySet<OverlayReason> = new Set(["activeVoiceInput", "waitingForVoiceResponse", "speakingResponse", "activePointerAnimation", "activeInkCapture", "screenContextTarget"]);
const HIDE_SECONDS = 1;

export class OverlayVisibility {
  private readonly own = new Set<OverlayReason>();
  private projected: ReadonlySet<OverlayReason> = new Set();
  private cancelHide?: () => void;

  constructor(private readonly clock: Clock, private readonly changed: () => void) {}

  get isVisible(): boolean {
    return this.own.size > 0 || this.projected.size > 0;
  }

  holds(reason: OverlayReason): boolean {
    return this.own.has(reason);
  }

  hold(reason: OverlayReason, isHeld: boolean): void {
    if (this.own.has(reason) === isHeld) return;
    if (isHeld) this.own.add(reason);
    else this.own.delete(reason);
    this.reasonsChanged();
  }

  /** What the interaction machine shows. */
  project(phase: OverlayPhase): void {
    const reasons = phase.type === "visible" ? phase.reasons : new Set(phase.type === "hiding" ? [phase.reason] : []);
    if (reasons.size === this.projected.size && [...reasons].every((reason) => this.projected.has(reason))) return;
    this.projected = reasons;
    this.reasonsChanged();
  }

  /** Nothing of this turn needs the cursor any more. */
  offerHide(): void {
    if (this.own.has("cursorPreferenceEnabled") || !this.isVisible) return;
    this.cancelHide?.();
    this.cancelHide = this.clock.after(HIDE_SECONDS, () => { if (!this.isInFlight) this.clear(); });
  }

  clear(): void {
    this.own.clear();
    this.projected = new Set();
    this.reasonsChanged();
  }

  private get isInFlight(): boolean {
    return [...this.own, ...this.projected].some((reason) => IN_FLIGHT.has(reason));
  }

  private reasonsChanged(): void {
    this.cancelHide?.();
    this.cancelHide = undefined;
    this.changed();
  }
}
