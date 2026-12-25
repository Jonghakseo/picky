/**
 * The number on the home screen icon while the app is open.
 *
 * The same number the Mac's minimized dock shows: Pickles the user has not opened since they completed, failed,
 * or started waiting (`dockUnreadBadgeCount`, from `PickyHUDDockMinimizedUnreadBadge`). A push sets it too
 * (`sw.ts`, with the gateway's `badgeCount`), but a push can be held back (someone is using the Mac, the ten
 * second throttle) and opening a room changes the count with no push at all, so the open app keeps it right from
 * the room list itself. A saved copy is not news and never touches the badge.
 *
 * A push also changes the icon behind this page's back, so the number is set again each time the list is known to be
 * current (`AppStore.roomsLiveAt`: a connection's first list, then every answered ping), even when it did not change.
 * Without that, a push while the app was away and a Pickle read on the Mac since left the push's number for good.
 *
 * Android has no Badging API; its icon mark follows the notifications themselves (`shown-notifications.ts`).
 */
import { effect } from "@preact/signals";
import { dockUnreadBadgeCount } from "../../../src/remote/status-presentation";
import type { AppStore } from "./store";

/** The Badging API. Present on an app installed on iOS or a computer, absent on Android and in most browser tabs. */
export interface BadgeNavigator {
  setAppBadge?(count?: number): Promise<void>;
  clearAppBadge?(): Promise<void>;
}

/** Sets the badge to `count`, or removes it at zero. Never throws: a badge is not worth an error. */
export async function setAppBadge(navigator: BadgeNavigator | undefined, count: number): Promise<void> {
  try {
    if (count > 0) await navigator?.setAppBadge?.(count);
    else await navigator?.clearAppBadge?.();
  } catch {
    // Badging is unavailable outside an installed app; nothing to recover.
  }
}

type BadgeStore = Pick<AppStore, "rooms" | "roomsLoaded" | "savedCopyAt" | "roomsLiveAt" | "pairing">;

/** Keeps the badge in step with the live room list until the returned function is called. */
export function startAppBadge(store: BadgeStore, navigator: BadgeNavigator | undefined = globalThis.navigator): () => void {
  let applied: number | undefined;
  let appliedAt: number | undefined;
  const apply = (count: number) => {
    if (count === applied) return;
    applied = count;
    void setAppBadge(navigator, count);
  };
  return effect(() => {
    // A phone that is no longer paired gets no more pushes, so a number left on the icon would never go away.
    if (store.pairing.value === "revoked") return void setAppBadge(navigator, 0);
    const liveAt = store.roomsLiveAt.value;
    if (!store.roomsLoaded.value || store.savedCopyAt.value !== undefined) return;
    if (liveAt !== appliedAt) applied = undefined;
    appliedAt = liveAt;
    apply(dockUnreadBadgeCount(store.rooms.value));
  });
}
