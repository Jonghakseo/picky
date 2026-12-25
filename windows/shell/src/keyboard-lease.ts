/**
 * The HUD borrows the keyboard. Its windows cannot be activated, so a click on the dock leaves the user's app in front; while a card is
 * open one of them can, and when the card closes, the window that had the keyboard before gets it back. Not when the user went to
 * another window meanwhile: that one keeps it (P05-032, P05-035, P02-132).
 */
import type { Foreground } from "./pointer";

export interface LeasingWindow {
  readonly handle: number;
  /** Turning it off takes the window out of the foreground if it is there, and may bring any other window forward. */
  setActivatable(isOn: boolean): void;
  focus(): void;
}

export class KeyboardLease {
  private lent?: { to: LeasingWindow; from: number };

  constructor(private readonly foreground: Foreground) {}

  take(window: LeasingWindow): void {
    const front = this.foreground.current();
    if (front === window.handle) return;
    // From one display's dock to another's: the user's app is still the one to go back to.
    const from = this.lent && front === this.lent.to.handle ? this.lent.from : front;
    if (this.lent && this.lent.to !== window) this.lent.to.setActivatable(false);
    this.lent = { to: window, from };
    window.setActivatable(true);
    this.foreground.give(window.handle);
    window.focus();
  }

  release(window: LeasingWindow): void {
    if (this.lent?.to !== window) return;
    const { from } = this.lent;
    const wasFront = this.foreground.current() === window.handle;
    this.end(window, wasFront ? from : undefined);
  }

  /** The window lost the keyboard: the user went elsewhere. */
  blurred(window: LeasingWindow): void {
    if (this.lent?.to === window && this.foreground.current() !== window.handle) this.end(window);
  }

  private end(window: LeasingWindow, next = this.foreground.current()): void {
    this.lent = undefined;
    window.setActivatable(false);
    if (next !== 0 && this.foreground.current() !== next) this.foreground.give(next);
  }
}
