import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as NavigationModule from "./navigation";

/**
 * A browser session history whose traversals report later, as a browser's do: `go()` returns at once and `popstate`
 * arrives in a later task. Only the browser is faked; navigation.ts and history-layers.ts run as they are.
 */
class AsyncHistory {
  entries: Array<{ state: unknown; url: string }>;
  index = 0;
  constructor(url: string, state: unknown, private readonly onPop: () => void) {
    this.entries = [{ state, url }];
  }
  get state(): unknown {
    return this.entries[this.index]!.state;
  }
  get url(): URL {
    return new URL(this.entries[this.index]!.url, "https://phone.test");
  }
  pushState(state: unknown, _title: string, url: string): void {
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push({ state, url });
    this.index += 1;
  }
  replaceState(state: unknown, _title: string, url?: string): void {
    this.entries[this.index] = { state, url: url ?? this.entries[this.index]!.url };
  }
  go(delta: number): void {
    setTimeout(() => {
      const next = Math.max(0, Math.min(this.entries.length - 1, this.index + delta));
      if (next === this.index) return;
      this.index = next;
      this.onPop();
    }, 0);
  }
  back(): void {
    this.go(-1);
  }
  /** The phone's back button. */
  pressBack(): Promise<void> {
    this.go(-1);
    return settle();
  }
  layerOfCurrent(): number {
    const state = this.state as { pickyLayer?: number } | null;
    return state?.pickyLayer ?? 0;
  }
}

/** Lets queued microtasks, the fake's traversals and the pushes waiting on them all run. */
async function settle(): Promise<void> {
  for (let round = 0; round < 6; round += 1) await new Promise((done) => setTimeout(done, 0));
}

type Navigation = typeof NavigationModule;

async function openAt(url: string, state: unknown = null): Promise<{ nav: Navigation; history: AsyncHistory; path: () => string }> {
  const listeners: Array<() => void> = [];
  const history = new AsyncHistory(url, state, () => listeners.forEach((listener) => listener()));
  vi.stubGlobal("history", history);
  vi.stubGlobal("location", {
    get pathname() { return history.url.pathname; },
    get search() { return history.url.search; },
    get hash() { return history.url.hash; },
    get href() { return history.url.href; },
  });
  vi.stubGlobal("addEventListener", (type: string, listener: () => void) => { if (type === "popstate") listeners.push(listener); });
  vi.stubGlobal("removeEventListener", () => {});
  vi.resetModules();
  const nav = await import("./navigation");
  nav.startNavigation();
  await settle();
  return { nav, history, path: () => history.url.pathname };
}

/** A sheet as `useBackLayer` drives it: open adds a layer, closing it by its own controls closes the layer. */
function sheet(nav: Navigation) {
  const state = { open: true, backs: 0 };
  const layer = nav.historyLayers.open(() => {
    state.backs += 1;
    state.open = false;
  });
  return {
    state,
    /** ✕, a tap outside, Esc or an action inside. */
    closeByItself: () => {
      state.open = false;
      layer.close();
    },
  };
}

describe("the phone's back with a sheet open", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("closes only the sheet and keeps the room", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const menu = sheet(nav);
    await settle();
    expect(history.entries).toHaveLength(3);
    expect(history.layerOfCurrent()).toBe(1);

    await history.pressBack();

    expect(menu.state).toEqual({ open: false, backs: 1 });
    expect(path()).toBe("/room/a");
    expect(nav.currentLocation.value.route).toEqual({ name: "room", roomId: "a" });
    // The next back leaves the room as it always did.
    await history.pressBack();
    expect(path()).toBe("/");
    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
  });

  it("takes the sheet's entry away when the sheet closes by itself, so one back still leaves the room", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const report = sheet(nav);
    await settle();

    report.closeByItself();
    await settle();

    expect(history.layerOfCurrent()).toBe(0);
    expect(path()).toBe("/room/a");
    expect(nav.currentLocation.value.route).toEqual({ name: "room", roomId: "a" });
    await history.pressBack();
    expect(path()).toBe("/");
    expect(report.state.backs).toBe(0);
  });

  it("closes a sheet over a sheet one step at a time", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const tools = sheet(nav);
    await settle();
    const call = sheet(nav);
    await settle();
    expect(history.layerOfCurrent()).toBe(2);

    await history.pressBack();
    expect(call.state.open).toBe(false);
    expect(tools.state.open).toBe(true);

    await history.pressBack();
    expect(tools.state.open).toBe(false);
    expect(path()).toBe("/room/a");
    expect(history.layerOfCurrent()).toBe(0);
  });

  it("steps over both entries at once when a sheet and the page inside it close together", async () => {
    const { nav, history } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const tools = sheet(nav);
    await settle();
    const call = sheet(nav);
    await settle();

    // The sheet's ✕ while a call is open: both unmount in one render.
    call.closeByItself();
    tools.closeByItself();
    await settle();

    expect(history.layerOfCurrent()).toBe(0);
    expect(history.url.pathname).toBe("/room/a");
    expect(history.index).toBe(1);
  });

  it("keeps one entry when one sheet closes and the next opens in the same tap (menu, then rename)", async () => {
    const { nav, history } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const menu = sheet(nav);
    await settle();

    menu.closeByItself();
    const rename = sheet(nav);
    await settle();

    expect(history.index).toBe(2);
    expect(history.layerOfCurrent()).toBe(1);
    await history.pressBack();
    expect(rename.state).toEqual({ open: false, backs: 1 });
    expect(menu.state.backs).toBe(0);
    expect(history.url.pathname).toBe("/room/a");
  });

  it("opens another screen from a sheet on the room's own entry, so back returns to the room", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const menu = sheet(nav);
    await settle();

    // "Duplicate" opens the copy while the menu goes away.
    nav.navigate({ name: "room", roomId: "copy" });
    menu.closeByItself();
    await settle();

    expect(path()).toBe("/room/copy");
    expect(history.entries.map((entry) => new URL(entry.url, "https://phone.test").pathname)).toEqual(["/", "/room/a", "/room/copy"]);
    await history.pressBack();
    expect(path()).toBe("/room/a");
    expect(history.layerOfCurrent()).toBe(0);
    expect(nav.currentLocation.value.route).toEqual({ name: "room", roomId: "a" });
  });

  it("leaves no empty sheet entry after a reload with a sheet open", async () => {
    const { history } = await openAt("/room/a", { pickyDepth: 1, pickyListDepth: 0, pickyLayer: 2 });
    // The two entries below the reloaded one: the room's own and the first sheet's.
    history.entries.unshift({ state: { pickyDepth: 1, pickyListDepth: 0, pickyLayer: 1 }, url: "/room/a" });
    history.entries.unshift({ state: { pickyDepth: 1, pickyListDepth: 0 }, url: "/room/a" });
    history.index = 2;

    vi.resetModules();
    const nav = await import("./navigation");
    nav.startNavigation();
    await settle();

    expect(history.index).toBe(0);
    expect(history.layerOfCurrent()).toBe(0);
  });

  it("goes back to the list from a room with a sheet open in one step", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const menu = sheet(nav);
    await settle();

    nav.backToList();
    await settle();

    expect(path()).toBe("/");
    expect(history.index).toBe(0);
    expect(menu.state.open).toBe(false);
    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
  });

  it("shows the list after a menu action that closes the menu and goes back to the list in the same tap", async () => {
    // Deleting an archived Pickle from its room menu: the menu closes and the room goes back to the list.
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    const menu = sheet(nav);
    await settle();

    nav.backToList();
    menu.closeByItself();
    await settle();

    expect(path()).toBe("/");
    expect(history.index).toBe(0);
    expect(nav.currentLocation.value.route).toEqual({ name: "rooms" });
  });

  it("goes back from a file preview opened under a sheet without stopping at the sheet's entry", async () => {
    const { nav, history, path } = await openAt("/");
    nav.navigate({ name: "room", roomId: "a" });
    await settle();
    nav.navigate({ name: "preview", roomId: "a", path: "/tmp/x.pdf" });
    await settle();
    const share = sheet(nav);
    await settle();

    nav.goBack();
    await settle();

    expect(path()).toBe("/room/a");
    expect(share.state.open).toBe(false);
    expect(history.layerOfCurrent()).toBe(0);
  });
});
