/**
 * The card above the room list that offers notifications once. The app's point
 * is that the phone rings when an answer is needed, and the only switch was
 * inside settings, so a phone paired and never set up stayed silent.
 *
 * The card asks; the permission prompt itself only follows a tap on "Turn on"
 * (app/push.ts). "Not now" is kept on this device and the card never returns.
 */
import type { PushAvailability } from "./push-policy";

export type PushPrompt =
  /** Offer to turn notifications on. */
  | "enable"
  /** Push needs the Home Screen app (iOS in Safari): offer the install guide instead. */
  | "install"
  | "hidden";

export interface PushPromptFacts {
  availability: PushAvailability;
  /** Whether this browser already has a push subscription; undefined until it was asked. */
  subscribed: boolean | undefined;
  /** "Not now" was chosen on this device. */
  dismissed: boolean;
}

export function pushPrompt({ availability, subscribed, dismissed }: PushPromptFacts): PushPrompt {
  if (dismissed) return "hidden";
  // Denied, unsupported, plain http, or push not set up on the Mac: a tap here could not
  // turn anything on. Settings explains each of them.
  if (!availability.available) return availability.reason === "iosNeedsHomeScreen" ? "install" : "hidden";
  return subscribed === false ? "enable" : "hidden";
}

export const PUSH_PROMPT_DISMISSED_KEY = "picky.pushPrompt.dismissed";

type PromptStorage = Pick<Storage, "getItem" | "setItem">;

export function readPushPromptDismissed(storage: PromptStorage | undefined): boolean {
  try {
    return storage?.getItem(PUSH_PROMPT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberPushPromptDismissed(storage: PromptStorage | undefined): void {
  try {
    storage?.setItem(PUSH_PROMPT_DISMISSED_KEY, "1");
  } catch {
    // Private mode without storage: the card goes away for this visit only.
  }
}
