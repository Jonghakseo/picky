/**
 * When the connection notice is shown (`AppStore.connectionNotice`): only once the phone has been without the Mac for
 * `CONNECTION_GRACE_MS` on screen. Coming back to the app usually finds a dead socket and has a new one within that time,
 * and a notice that flashes by says nothing. Time in the background does not count: coming back starts the wait over, so
 * the state from before is not what shows first. Once shown it follows every change at once. Leaving keeps the notice as it
 * is, because its open details would otherwise step history back while the page may be going away.
 */
import { computed, effect, signal } from "@preact/signals";
import { connectionNotice } from "./connection-notice";
import type { AppStore } from "./store";

export const CONNECTION_GRACE_MS = 1_000;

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
  const lost = computed(() => notice.value !== undefined);
  const due = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startOver = (): void => {
    clearTimeout(timer);
    due.value = false;
    if (lost.peek() && page.visibilityState !== "hidden") timer = setTimeout(() => (due.value = true), CONNECTION_GRACE_MS);
  };
  const onVisibility = (): void => {
    if (page.visibilityState === "hidden") clearTimeout(timer);
    else startOver();
  };
  page.addEventListener("visibilitychange", onVisibility);
  const stopWaiting = effect(() => {
    void lost.value;
    startOver();
  });
  const stopNotice = effect(() => void (store.connectionNotice.value = due.value ? notice.value : undefined));
  return () => {
    page.removeEventListener("visibilitychange", onVisibility);
    clearTimeout(timer);
    stopWaiting();
    stopNotice();
  };
}
