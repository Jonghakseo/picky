import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdater, documentBuildId, isTextEntry, type ReloadFacts } from "./app-update";

afterEach(() => { vi.unstubAllGlobals(); });

/** A phone whose page runs build `old`, with storage and timers it can inspect. */
function phone(initial: Partial<ReloadFacts> = {}) {
  const state = {
    facts: { visible: true, interacting: false, busy: false, ...initial } as ReloadFacts,
    attempted: undefined as string | undefined,
    storable: true,
    reloads: 0,
    pendingRetry: undefined as (() => void) | undefined,
  };
  const serviceWorker = new EventTarget();
  vi.stubGlobal("navigator", { serviceWorker });
  const updater = new AppUpdater("old", {
    facts: () => state.facts,
    attempted: () => state.attempted,
    markAttempted: (buildId) => {
      if (!state.storable) return false;
      state.attempted = buildId;
      return true;
    },
    forgetAttempt: () => {
      state.attempted = undefined;
    },
    reload: () => {
      state.reloads += 1;
    },
    later: (check) => {
      state.pendingRetry = check;
      return () => {
        if (state.pendingRetry === check) state.pendingRetry = undefined;
      };
    },
  });
  return { state, updater, serviceWorker };
}

describe("AppUpdater", () => {
  it("reloads at once into a new build when nothing is in use", () => {
    const { state, updater } = phone();
    updater.offer("new");
    expect(state.reloads).toBe(1);
    expect(state.attempted).toBe("new");
  });

  it("stays on the running build when the gateway serves the same one, or names none", () => {
    const { state, updater } = phone();
    updater.offer("old");
    updater.offer(undefined);
    expect(state.reloads).toBe(0);
    expect(state.pendingRetry).toBeUndefined();
  });

  it.each([
    ["the user is typing or has a sheet open", { interacting: true }],
    ["a command, upload or recording is in flight", { busy: true }],
    ["the app is in the background", { visible: false }],
  ])("waits while %s, then reloads once that ends", (_case, blocked) => {
    const { state, updater } = phone(blocked);
    updater.offer("new");
    expect(state.reloads).toBe(0);

    // Still blocked when the retry fires: keep waiting.
    state.pendingRetry?.();
    expect(state.reloads).toBe(0);

    state.facts = { visible: true, interacting: false, busy: false };
    state.pendingRetry?.();
    expect(state.reloads).toBe(1);
    expect(state.pendingRetry).toBeUndefined();
  });

  it("reloads when focus leaves the field, without waiting for the retry", () => {
    const { state, updater } = phone({ interacting: true });
    updater.offer("new");
    state.facts = { ...state.facts, interacting: false };
    updater.check();
    expect(state.reloads).toBe(1);
  });

  it("does not reload again for a build it already reloaded for (a stale shell must not loop)", () => {
    const { state, updater } = phone();
    state.attempted = "new";
    updater.offer("new");
    expect(state.reloads).toBe(0);
    // A later build is a new attempt.
    updater.offer("newer");
    expect(state.reloads).toBe(1);
  });

  it("tries once more after a new service worker takes over, when the reload met the old cached shell on a slow network", () => {
    const { state, updater, serviceWorker } = phone();
    // The reload for `new` already happened, and the slow network left the old cached shell on screen.
    state.attempted = "new";
    updater.offer("new");
    expect(state.reloads).toBe(0);

    serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(state.reloads).toBe(1);
    // Still the old shell after that reload: no loop, until the next service worker.
    updater.offer("new");
    expect(state.reloads).toBe(1);
  });

  it("stays put when a new service worker takes over a page already on the served build", () => {
    const { state, updater, serviceWorker } = phone();
    updater.offer("old");
    serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(state.reloads).toBe(0);
  });

  it("leaves the reload to the user when it cannot record the attempt", () => {
    const { state, updater } = phone();
    state.storable = false;
    updater.offer("new");
    expect(state.reloads).toBe(0);
  });
});

describe("isTextEntry", () => {
  it("counts fields that take typing", () => {
    expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT" })).toBe(true);
    expect(isTextEntry({ tagName: "input", type: "search" })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("does not count buttons, toggles or nothing", () => {
    expect(isTextEntry({ tagName: "BUTTON" })).toBe(false);
    expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextEntry({ tagName: "BODY" })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe("documentBuildId", () => {
  it("reads a built page's id and ignores the unbuilt template", () => {
    expect(documentBuildId("3fa9c01b")).toBe("3fa9c01b");
    expect(documentBuildId("%BUILD_ID%")).toBeUndefined();
    expect(documentBuildId(undefined)).toBeUndefined();
  });
});
