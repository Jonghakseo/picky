/** What the window around every page is given: the Mac's render gallery (PickyTests/PickyHubRenderGalleryTests.swift) as values. */
import { signal } from "@preact/signals";
import type { HubSidebarProps } from "../../src/hub/shell/Sidebar";

export type Call = [name: string, ...values: unknown[]];
/** Every action the page under test asked its host for. */
export const calls: Call[] = [];

/** `actions` that note each call before they run it. */
export function recorded<Actions extends object>(actions: Actions, prefix = ""): Actions {
  return Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, typeof action === "function" ? (...values: unknown[]) => {
    calls.push([prefix + name, ...values]);
    return (action as (...all: unknown[]) => unknown)(...values);
  } : recorded(action as object, `${prefix}${name}.`)])) as Actions;
}

const query = new URLSearchParams(location.search);
type Sidebar = Omit<HubSidebarProps, "navigator" | "actions">;

/** The gallery's Mac had two displays, no updater, and nothing new. */
export const sidebar = signal<Sidebar>({
  dock: { displays: [{ id: "1", name: "Built-in" }, { id: "2", name: "Studio" }], visibility: { defaultVisible: true, byDisplay: {} }, hubDisplay: "1" },
  quit: { requiresRestart: false, hostRunsInBackground: false, isBusy: false },
  appearance: query.get("theme") === "dark" ? "dark" : "light",
  version: "Picky 1.0 (1)",
});

export const sidebarActions = recorded<HubSidebarProps["actions"]>({
  runUpdate: () => undefined,
  setDockVisible: (display, visible) => { sidebar.value = { ...sidebar.value, dock: { ...sidebar.value.dock, visibility: { ...sidebar.value.dock.visibility, byDisplay: { ...sidebar.value.dock.visibility.byDisplay, [display]: visible } } } }; },
  sendFeedback: () => undefined,
  setAppearance: (appearance) => {
    sidebar.value = { ...sidebar.value, appearance };
    document.documentElement.dataset.theme = appearance;
  },
  quit: () => undefined,
});
