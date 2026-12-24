import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as NavigationModule from "./navigation";

/**
 * A browser session history: entries with state and URL, a cursor, and
 * `popstate` on traversal. Only the browser is faked; navigation.ts runs as is.
 */
class FakeHistory {
  entries: Array<{ state: unknown; url: string }>;
  index = 0;
  constructor(url: string, private readonly onPop: () => void) {
    this.entries = [{ state: null, url }];
  }
  get state(): unknown {
    return this.entries[this.index].state;
  }
  get url(): URL {
    return new URL(this.entries[this.index].url, "https://phone.test");
  }
  pushState(state: unknown, _title: string, url: string): void {
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push({ state, url });
    this.index += 1;
  }
  replaceState(state: unknown, _title: string, url?: string): void {
    this.entries[this.index] = { state, url: url ?? this.entries[this.index].url };
  }
  go(delta: number): void {
    this.index = Math.max(0, Math.min(this.entries.length - 1, this.index + delta));
    this.onPop();
  }
  back(): void {
    this.go(-1);
  }
}

type Navigation = typeof NavigationModule;

async function openAt(url: string): Promise<{ nav: Navigation; history: FakeHistory; path: () => string }> {
  const listeners: Array<() => void> = [];
  const history = new FakeHistory(url, () => listeners.forEach((listener) => listener()));
  vi.stubGlobal("history", history);
  vi.stubGlobal("location", {
    get pathname() { return history.url.pathname; },
    get search() { return history.url.search; },
    get hash() { return history.url.hash; },
    get href() { return history.url.pathname + history.url.search + history.url.hash; },
  });
  vi.stubGlobal("addEventListener", (type: string, listener: () => void) => { if (type === "popstate") listeners.push(listener); });
  vi.stubGlobal("removeEventListener", () => {});
  vi.resetModules();
  const nav = await import("./navigation");
  nav.startNavigation();
  return { nav, history, path: () => history.url.pathname };
}

describe("the room header's back", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("returns to the list from a room opened through another room's link, rewinding past both rooms", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    nav.navigate({ name: "room", roomId: "b" });

    nav.backToList();

    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
    expect(path()).toBe("/");
    // The list's own entry, not a new one: nothing to walk back through.
    expect(history.index).toBe(0);
  });

  it("returns to the list from a room a notification opened in the running app", async () => {
    const { nav, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    nav.navigate({ name: "preview", roomId: "a", path: "/tmp/x.md" });
    nav.navigate({ name: "room", roomId: "from-push" });

    nav.backToList();

    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
    expect(path()).toBe("/");
  });

  it("replaces a room the PWA was opened straight into with the list instead of leaving the app", async () => {
    const { nav, history, path } = await openAt("/room/from-push");
    nav.navigate({ name: "room", roomId: "linked" });

    nav.backToList();

    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
    expect(path()).toBe("/");
    expect(history.entries).toHaveLength(2);
  });

  it("leaves the general back alone: a file preview still returns to its room", async () => {
    const { nav, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    nav.navigate({ name: "preview", roomId: "a", path: "/tmp/x.md" });

    nav.goBack();

    expect(path()).toBe("/room/a");
  });
});
