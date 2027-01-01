/**
 * What the connection notice says, from the transport's status changes as the store records them:
 * a socket that just dropped is "reconnecting", attempts that keep failing are "can't reach your Mac",
 * and a browser without a network says so instead of blaming the Mac.
 */
import { describe, expect, it, vi } from "vitest";
import { connectionNotice } from "./connection-notice";
import { AppStore } from "./store";
import type { Transport, TransportHandlers } from "./transport";

function storeWithTransport(): { store: AppStore; status: TransportHandlers["status"] } {
  let handlers!: TransportHandlers;
  const transport = { start: (value: TransportHandlers) => void (handlers = value), stop: vi.fn(), send: vi.fn() } as unknown as Transport;
  const store = new AppStore(transport);
  store.start();
  return { store, status: (status) => handlers.status(status) };
}

const shown = (store: AppStore) =>
  connectionNotice({ status: store.connection.value, deviceOnline: store.deviceOnline.value, failedAttempts: store.failedAttempts.value, macConnected: true });

describe("the connection notice", () => {
  it("says nothing while the socket is open", () => {
    const { store, status } = storeWithTransport();
    status("open");
    expect(shown(store)).toBeUndefined();
  });

  it("names the Mac only while the socket is open", () => {
    const facts = { deviceOnline: true, failedAttempts: 0, macConnected: false };
    expect(connectionNotice({ ...facts, status: "open" })).toBe("macOffline");
    expect(connectionNotice({ ...facts, status: "connecting" })).toBe("reconnecting");
  });

  it("is reconnecting right after a drop, and can't reach the Mac once an attempt fails", () => {
    const { store, status } = storeWithTransport();
    status("open");
    status("offline");
    status("connecting");
    expect(shown(store)).toBe("reconnecting");
    status("offline");
    expect(shown(store)).toBe("unreachable");
    status("connecting");
    expect(shown(store)).toBe("unreachable");
    status("open");
    expect(shown(store)).toBeUndefined();
    status("offline");
    expect(shown(store)).toBe("reconnecting");
  });

  it("can't reach the Mac when the first attempt fails", () => {
    const { store, status } = storeWithTransport();
    status("connecting");
    status("offline");
    expect(shown(store)).toBe("unreachable");
  });

  it("blames the device's network when the browser is offline", () => {
    const { store, status } = storeWithTransport();
    store.deviceOnline.value = false;
    status("connecting");
    status("offline");
    expect(shown(store)).toBe("deviceOffline");
  });

  it("does not blame the Mac for attempts made while the device was offline", () => {
    const { store, status } = storeWithTransport();
    status("open");
    store.deviceOnline.value = false;
    status("offline");
    status("connecting");
    status("offline");
    store.deviceOnline.value = true;
    status("connecting");
    expect(shown(store)).toBe("reconnecting");
  });
});
