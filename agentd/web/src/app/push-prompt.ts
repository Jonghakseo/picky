/**
 * The card above the room list that offers notifications once. The app's point
 * is that the phone rings when an answer is needed, and the only switch was
 * inside settings, so a phone paired and never set up stayed silent.
 *
 * The card asks; the permission prompt itself only follows a tap on "Turn on"
 * (app/push.ts). "Not now", or turning notifications on from the card or from
 * settings, is kept on this device and the card never returns, not even after
 * notifications are turned off again.
 */
import { pushAvailability, type PushEnvironment } from "./push-policy";

export type PushPrompt =
  /** Offer to turn notifications on. */
  | "enable"
  /** Push needs the Home Screen app (iOS in Safari): offer the install guide instead. */
  | "install"
  | "hidden";

export interface PushPromptFacts {
  environment: PushEnvironment;
  /** Whether this browser already has a push subscription; undefined until it was asked. */
  subscribed: boolean | undefined;
  /** "Not now" was chosen on this device. */
  dismissed: boolean;
}

export function pushPrompt({ environment, subscribed, dismissed }: PushPromptFacts): PushPrompt {
  if (dismissed) return "hidden";
  const availability = pushAvailability(environment);
  if (!availability.available) {
    // iOS Safari is answered before the other checks, but the Home Screen app would still need
    // https and push set up on the Mac; without them installing turns nothing on.
    if (availability.reason === "iosNeedsHomeScreen" && environment.secureContext && environment.vapidKey) return "install";
    // Denied, unsupported, plain http, or push not set up on the Mac: a tap here could not
    // turn anything on. Settings explains each of them.
    return "hidden";
  }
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
