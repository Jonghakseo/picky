/**
 * When the connection notice is shown (`AppStore.connectionNotice`): only once a paired phone has been without the Mac for
 * `CONNECTION_GRACE_MS` on screen. Coming back to the app usually finds a dead socket and has a new one within that time,
 * and a notice that flashes by says nothing. Time in the background does not count: coming back starts the wait over, so
 * the state from before is not what shows first, unless its details are open (they send people to Settings or Tailscale
 * and back). Once shown it follows every change at once. Leaving keeps the notice as it is, because closing its details
 * would step history back while the page may be going away.
 */
import { computed, effect, signal } from "@preact/signals";
import { connectionNotice } from "./connection-notice";
import type { AppStore } from "./store";

export const CONNECTION_GRACE_MS = 1_000;

/** The notice's details are open (screens/ConnectionStatus.tsx). */
export const connectionDetailsOpen = signal(false);

/** Keeps `store.connectionNotice` current; returns the stop function. */
export function watchConnection(store: AppStore, page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">): () => void {
  const notice = computed(() =>
    connectionNotice({
      status: store.connection.value,
      deviceOnline: store.deviceOnline.value,
      failedAttempts: store.failedAttempts.value,
      macConnected: store.mac.value.connected,
    }),
  );
  // Pairing and the lock have screens of their own; the wait starts with the rooms.
  const lost = computed(() => notice.value !== undefined && store.pairing.value === "paired" && !store.remoteLocked.value);
  const due = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startOver = (): void => {
    clearTimeout(timer);
    due.value = false;
    if (lost.peek() && page.visibilityState !== "hidden") timer = setTimeout(() => (due.value = true), CONNECTION_GRACE_MS);
  };
  const onVisibility = (): void => {
    if (page.visibilityState === "hidden") clearTimeout(timer);
    else if (!(due.value && connectionDetailsOpen.value)) startOver();
  };
  page.addEventListener("visibilitychange", onVisibility);
  const stopWaiting = effect(() => {
    if (lost.value) {
      if (!due.peek()) startOver();
      return;
    }
    // A moment later: the socket opens just before the welcome says whether the Mac is there, and one notice may follow another.
    queueMicrotask(() => {
      if (!lost.peek()) startOver();
    });
  });
  const stopNotice = effect(() => void (store.connectionNotice.value = due.value && lost.value ? notice.value : undefined));
  return () => {
    page.removeEventListener("visibilitychange", onVisibility);
    clearTimeout(timer);
    stopWaiting();
    stopNotice();
  };
}
