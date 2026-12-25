/**
 * The mascot while Picky operates an app: it flies to the element, stays there, presses, or shakes its head
 * (`PickyDeviceControlMascotBridge`). Whoever runs the steps drives it; no such runner exists on Windows yet.
 */
import type { Point, Rect } from "../interaction/geometry";
import type { InteractionEvent } from "../interaction/interaction-event";
import type { PointerSource } from "../interaction/interaction-state";
import type { Clock } from "./ports";

/** How fast it flies; the overlay turns it into a time for the distance. */
export interface FlightPace {
  readonly pointsPerSecond: number;
  readonly shortest: number;
  readonly longest: number;
}

export interface MascotEffect {
  /** Grows with every request: the same effect asked for twice plays twice. */
  readonly id: number;
  readonly effect: "press" | "shake";
}

export interface DeviceHold {
  readonly pointerID: string;
  readonly pace?: FlightPace;
}

export class DeviceMascot {
  hold?: DeviceHold;
  effect?: MascotEffect;
  private count = 0;
  private arrival?: (hasArrived: boolean) => void;

  constructor(private readonly options: { readonly clock: Clock; readonly accept: (event: InteractionEvent) => void; readonly changed: () => void }) {}

  /** To `at`, before anything the agent points at. Resolves with whether it landed within `timeout` seconds. */
  fly(at: Point, displayFrame: Rect, timeout: number, pace?: FlightPace): Promise<boolean> {
    return new Promise((resolve) => {
      this.take("deviceControl", at, displayFrame, pace);
      const cancel = this.options.clock.after(timeout, () => settle(false));
      const settle = (hasArrived: boolean): void => {
        cancel();
        if (this.arrival === settle) this.arrival = undefined;
        resolve(hasArrived);
      };
      this.arrival = settle;
    });
  }

  /** Between two steps. Anything else may have the mascot meanwhile. */
  park(at: Point, displayFrame: Rect): void {
    this.take("deviceControlWaiting", at, displayFrame, this.hold?.pace);
  }

  /** The overlay says that the mascot landed. */
  arrived(pointerID: string): void {
    if (this.hold?.pointerID === pointerID) this.arrival?.(true);
  }

  play(effect: MascotEffect["effect"]): void {
    this.effect = { id: (this.effect?.id ?? 0) + 1, effect };
    this.options.changed();
  }

  /** The run is over. With `pointerID` only that hold ends: a newer run's stays. */
  release(pointerID = this.hold?.pointerID): void {
    if (pointerID === undefined || this.hold?.pointerID !== pointerID) return;
    this.arrival?.(false);
    this.hold = undefined;
    this.options.accept({ type: "pointerCancelled", pointerID, reason: "unknown" });
  }

  private take(source: PointerSource, screenLocation: Point, displayFrame: Rect, pace: FlightPace | undefined): void {
    this.arrival?.(false);
    this.count += 1;
    const pointerID = `device-control-${this.count}`;
    this.hold = { pointerID, ...(pace ? { pace } : {}) };
    this.options.accept({ type: "pointerRequested", target: { id: pointerID, source, screenLocation, displayFrame, bubbleText: "", duration: 0, returnsToCursor: false, parksAtTarget: false } });
  }
}
