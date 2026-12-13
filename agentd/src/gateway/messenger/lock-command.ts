/**
 * `/lock` in a messenger (docs/remote-messenger-plan.md, "명령"): the owner locks the phone and web channel after one
 * confirmation button, for a lost phone. Only the Mac turns it back on, so `/unlock` only says where.
 *
 * One confirmation at a time, good for `LOCK_CONFIRM_TTL_MS`. Its buttons carry a random nonce, so a button on an older
 * confirmation (or one from before a restart) never locks.
 */
import { randomBytes } from "node:crypto";
import type { MessengerCopy } from "./copy.js";
import type { MessengerButton } from "./types.js";

export const LOCK_BUTTON_PREFIX = "lock:";
export const LOCK_CONFIRM_TTL_MS = 2 * 60_000;

export type LockPress = "confirm" | "cancel" | "stale";

interface PendingConfirmation {
  nonce: string;
  expiresAtMs: number;
}

export function isLockButton(data: string): boolean {
  return data.startsWith(LOCK_BUTTON_PREFIX);
}

export class LockConfirmations {
  private pending?: PendingConfirmation;

  /** A new confirmation replaces any earlier one; returns its buttons. */
  offer(copy: MessengerCopy, nowMs: number): MessengerButton[][] {
    const nonce = randomBytes(6).toString("base64url");
    this.pending = { nonce, expiresAtMs: nowMs + LOCK_CONFIRM_TTL_MS };
    return [[
      { label: copy.lockButton, data: `${LOCK_BUTTON_PREFIX}${nonce}:y` },
      { label: copy.lockCancelButton, data: `${LOCK_BUTTON_PREFIX}${nonce}:n` },
    ]];
  }

  /** Reads a press of a lock button; the confirmation is spent either way. */
  press(data: string, nowMs: number): LockPress {
    const [nonce, answer] = data.slice(LOCK_BUTTON_PREFIX.length).split(":");
    const pending = this.pending;
    if (!pending || pending.nonce !== nonce || nowMs > pending.expiresAtMs) return "stale";
    this.pending = undefined;
    return answer === "y" ? "confirm" : "cancel";
  }
}
