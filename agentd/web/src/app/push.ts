/**
 * Web Push subscription from the app side. The permission prompt only ever
 * follows a tap (iOS requires it, and asking unprompted is how people turn
 * notifications off for good).
 */
import type { RemotePushSubscription } from "../../../src/remote/protocol";
import { decodeVapidKey, permissionOutcome, pushAvailability, pushBlockedKey, type PushAvailability, type PushEnvironment } from "./push-policy";
import type { PlatformFacts } from "./platform";
import { rememberPushPromptDismissed } from "./push-prompt";
import type { Transport } from "./transport";

export function readPushEnvironment(platform: PlatformFacts, vapidKey: string | undefined): PushEnvironment {
  return {
    ios: platform.ios,
    standalone: platform.standalone,
    secureContext: platform.secureContext,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: typeof globalThis.PushManager !== "undefined",
    notificationPermission: typeof Notification === "undefined" ? "default" : Notification.permission,
    vapidKey: Boolean(vapidKey),
  };
}

export function readPushAvailability(platform: PlatformFacts, vapidKey: string | undefined): PushAvailability {
  return pushAvailability(readPushEnvironment(platform, vapidKey));
}

/** Reads this browser's subscription into the shared signal; a failed read leaves it as it was. */
export function refreshPushSubscribed(target: { value: boolean | undefined }): void {
  void isSubscribed().then(
    (value) => (target.value = value),
    () => undefined,
  );
}

export async function isSubscribed(): Promise<boolean> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration) return false;
  return (await registration.pushManager.getSubscription()) !== null;
}

export type EnablePushResult = "enabled" | "denied" | "dismissed" | "failed";

export async function enablePush(transport: Transport, vapidKey: string): Promise<EnablePushResult> {
  try {
    const outcome = permissionOutcome(await Notification.requestPermission());
    if (outcome !== "granted") return outcome;
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidKey(vapidKey) as BufferSource,
      }));
    await transport.pushSubscribe(subscription.toJSON() as RemotePushSubscription);
    return "enabled";
  } catch {
    return "failed";
  }
}

/**
 * "Turn on", from settings and from the room list's card alike: asks for the permission, subscribes,
 * and names the copy to show when that did not happen. Once it worked, the card's one offer is
 * spent: turning notifications off later in settings does not bring the card back.
 */
export async function turnOnPush(
  transport: Transport,
  vapidKey: string | undefined,
  ios: boolean,
  deps: { enable?: typeof enablePush; storage?: Pick<Storage, "getItem" | "setItem"> } = {},
): Promise<{ enabled: boolean; messageKey?: string }> {
  const result = await (deps.enable ?? enablePush)(transport, vapidKey ?? "");
  switch (result) {
    case "enabled":
      rememberPushPromptDismissed(deps.storage ?? globalThis.localStorage);
      return { enabled: true };
    case "denied":
      return { enabled: false, messageKey: pushBlockedKey("denied", ios) };
    case "dismissed":
      return { enabled: false, messageKey: "remote.settings.notifications.dismissed" };
    case "failed":
      return { enabled: false, messageKey: "remote.settings.notifications.failed" };
  }
}

export async function disablePush(transport: Transport): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  const endpoint = subscription?.endpoint;
  await subscription?.unsubscribe();
  await transport.pushUnsubscribe(endpoint);
}
