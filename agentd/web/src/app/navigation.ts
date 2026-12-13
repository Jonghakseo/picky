/**
 * History API navigation. One signal holds the current location so screens
 * re-render on `popstate` (the phone's back swipe) exactly as they do on a tap.
 */
import { signal } from "@preact/signals";
import { HistoryLayers, layerLevel } from "./history-layers";
import { parseLocation, routeHref, sameRoute, type ParsedLocation, type Route } from "./router";

function readLocation(): ParsedLocation {
  return parseLocation(globalThis.location?.pathname ?? "/", globalThis.location?.search ?? "", globalThis.location?.hash ?? "");
}

export const currentLocation = signal<ParsedLocation>(readLocation());

/**
 * Open sheets as history entries (app/history-layers.ts). Every history change of this module goes through it, so a
 * sheet's entry leaving and a screen's entry arriving happen in order.
 */
export const historyLayers = new HistoryLayers({
  history: () => globalThis.history,
  href: () => globalThis.location?.href ?? "",
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
  queueMicrotask: (run) => globalThis.queueMicrotask(run),
});

export function startNavigation(): () => void {
  // The entry the PWA opened at gets a depth too, so "back to the list" can rewind to it when it is the list.
  if (typeof globalThis.history?.state?.pickyDepth !== "number") {
    history.replaceState(entryState(0, currentLocation.value.route, undefined), "", globalThis.location?.href);
  }
  const onPop = () => {
    // A step the app made to drop a sheet's entry: the screen is already where it should be.
    if (historyLayers.handlePopState()) return;
    const next = readLocation();
    const held = currentLocation.value;
    // Back over a sheet's entry keeps the URL: the screen stays as it is and only the sheet closed.
    if (sameRoute(next.route, held.route) && next.pairCode === held.pairCode) return;
    currentLocation.value = next;
  };
  globalThis.addEventListener("popstate", onPop);
  // Opened on a sheet's entry (a reload while a sheet was open): no sheet is open now, so step back to the screen's.
  historyLayers.start();
  return () => globalThis.removeEventListener("popstate", onPop);
}

export function navigate(route: Route, options: { replace?: boolean } = {}): void {
  const held = currentLocation.value;
  if (!options.replace && sameRoute(held.route, route)) return;
  const href = routeHref(route);
  // Query parameters the app does not own (`demo`, `theme`) survive navigation
  // so a demo session stays a demo session.
  const keep = preservedQuery();
  const url = keep ? `${href}${href.includes("?") ? "&" : "?"}${keep}` : href;
  currentLocation.value = { route };
  // The sheets of the screen being left take their entries with them first.
  historyLayers.leave();
  historyLayers.whenSettled(() => {
    // The depth counts entries this page pushed, so "back" can tell an in-app
    // step from the entry the PWA was opened at (a notification or a link).
    const depth = inAppDepth();
    const listDepth = listEntryDepth();
    if (options.replace) history.replaceState(entryState(depth, route, listDepth === depth ? undefined : listDepth), "", url);
    else history.pushState(entryState(depth + 1, route, listDepth), "", url);
  });
}

/**
 * The room header's back: always the room list, whatever the room was reached
 * from (another room's link, a notification, a new Pickle). It rewinds history
 * to the list's own entry when there is one, so the back gesture afterwards
 * does not walk through the rooms in between; otherwise the list replaces the
 * current entry. The phone's back gesture itself still steps one entry back.
 */
export function backToList(): void {
  if (currentLocation.value.route.name === "rooms") return;
  historyLayers.whenSettled(() => {
    const depth = inAppDepth();
    const listDepth = listEntryDepth();
    if (listDepth !== undefined && listDepth < depth) {
      // Open sheets' entries sit above the room's own and go with this step.
      const layers = layerLevel(history.state);
      historyLayers.detachAll(true);
      history.go(listDepth - depth - layers);
      return;
    }
    navigate({ name: "rooms" }, { replace: true });
  });
}

/** Each entry records its depth and the depth of the nearest room-list entry at or below it. */
function entryState(depth: number, route: Route, belowListDepth: number | undefined): { pickyDepth: number; pickyListDepth?: number } {
  const listDepth = route.name === "rooms" ? depth : belowListDepth;
  return listDepth === undefined ? { pickyDepth: depth } : { pickyDepth: depth, pickyListDepth: listDepth };
}

function listEntryDepth(): number | undefined {
  const state: unknown = globalThis.history?.state;
  const depth = typeof state === "object" && state !== null ? (state as { pickyListDepth?: unknown }).pickyListDepth : undefined;
  return typeof depth === "number" && depth >= 0 ? depth : undefined;
}

/**
 * Returns to the previous in-app screen, so the screen comes back the way it
 * was left (the room list keeps its group filter). Opened straight into a
 * screen, there is nothing in-app to return to and the fallback replaces it.
 */
export function goBack(fallback: Route = { name: "rooms" }): void {
  historyLayers.whenSettled(() => {
    if (inAppDepth() > 0) {
      const layers = layerLevel(history.state);
      historyLayers.detachAll(true);
      history.go(-1 - layers);
      return;
    }
    navigate(fallback, { replace: true });
  });
}

function inAppDepth(): number {
  const state: unknown = globalThis.history?.state;
  const depth = typeof state === "object" && state !== null ? (state as { pickyDepth?: unknown }).pickyDepth : undefined;
  return typeof depth === "number" && depth > 0 ? depth : 0;
}

const PRESERVED_PARAMS = ["demo", "theme", "scale"];

function preservedQuery(): string {
  const source = new URLSearchParams(globalThis.location?.search ?? "");
  const kept = new URLSearchParams();
  for (const name of PRESERVED_PARAMS) {
    const value = source.get(name);
    if (value !== null) kept.set(name, value);
  }
  const text = kept.toString();
  return text;
}
