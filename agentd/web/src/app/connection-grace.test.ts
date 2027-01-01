/** When the connection notice is shown: after a second without the Mac on screen, and never for a state from the background. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_GRACE_MS, watchConnection } from "./connection-grace";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

class FakePage extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  show(visible: boolean): void {
    this.visibilityState = visible ? "visible" : "hidden";
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

function connected() {
  let handlers!: TransportHandlers;
  const transport = { start: (value: TransportHandlers) => void (handlers = value), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
  const store = new AppStore(transport);
  const page = new FakePage();
  store.start();
  store.mac.value = { ...store.mac.value, connected: true };
  handlers.status("open");
  watchConnection(store, page as unknown as Document);
  return { store, page, status: (status: "connecting" | "open" | "offline") => handlers.status(status) };
}

describe("the connection notice on screen", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stays away when the connection is back within the grace time, a failed attempt included", () => {
    const { store, status } = connected();
    const shown = vi.fn();
    store.connectionNotice.subscribe((notice) => notice && shown(notice));
    status("offline");
    status("connecting");
    status("offline");
    status("connecting");
    vi.advanceTimersByTime(CONNECTION_GRACE_MS - 1);
    status("open");
    vi.advanceTimersByTime(10_000);
    expect(shown).not.toHaveBeenCalled();
  });

  it("shows a loss that lasts, whatever the attempts do meanwhile, and goes at once when connected", () => {
    const { store, status } = connected();
    status("offline");
    status("connecting");
    vi.advanceTimersByTime(CONNECTION_GRACE_MS / 2);
    status("offline");
    status("connecting");
    vi.advanceTimersByTime(CONNECTION_GRACE_MS / 2);
    expect(store.connectionNotice.value).toBe("unreachable");
    status("open");
    expect(store.connectionNotice.value).toBeUndefined();
    status("offline");
    expect(store.connectionNotice.value).toBeUndefined();
    vi.advanceTimersByTime(CONNECTION_GRACE_MS);
    expect(store.connectionNotice.value).toBe("reconnecting");
  });

  it("coming back to the app starts the grace time over", () => {
    const { store, page, status } = connected();
    page.show(false);
    status("offline");
    status("connecting");
    vi.advanceTimersByTime(60_000);
    page.show(true);
    expect(store.connectionNotice.value).toBeUndefined();
    vi.advanceTimersByTime(CONNECTION_GRACE_MS - 1);
    expect(store.connectionNotice.value).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(store.connectionNotice.value).toBe("reconnecting");
    // Left and back with the notice up: it stays while leaving (the page may be unloading) and waits again after.
    page.show(false);
    expect(store.connectionNotice.value).toBe("reconnecting");
    page.show(true);
    expect(store.connectionNotice.value).toBeUndefined();
  });

  it("names a Mac that stays away while the socket is open", () => {
    const { store } = connected();
    store.mac.value = { ...store.mac.value, connected: false };
    vi.advanceTimersByTime(CONNECTION_GRACE_MS);
    expect(store.connectionNotice.value).toBe("macOffline");
  });
});
