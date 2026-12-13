/**
 * Routes: `/` room list, `/room/<id>` conversation, `/settings`, `/pair`,
 * `/install` for the Home Screen guide (from the room list's notification card on
 * iOS Safari), `/preview?room=<id>&path=<path>` for the read-only file preview, and `/share?id=<id>` for what another
 * app shared (share-target.ts; `missed=1` or `failed=1` when nothing could be kept). `/?new=pickle` is the room list with
 * the New Pickle sheet open, `/?new=inbox` with the quick capture sheet (the Home Screen shortcuts).
 * `#pair=<code>` on any route opens pairing with the code filled, which is what
 * the Mac QR encodes (`<publicUrl>/#pair=<code>`).
 */
import { MAIN_ROOM_ID } from "../../../src/remote/constants";

export type Route =
  | { name: "rooms"; newPickle?: true; inbox?: true }
  | { name: "room"; roomId: string }
  | { name: "settings" }
  | { name: "pair" }
  | { name: "install" }
  | { name: "preview"; roomId: string; path: string }
  | { name: "share"; id?: string; problem?: "missed" | "failed" | "refused" };

export interface ParsedLocation {
  route: Route;
  /** Pairing code carried in the fragment, if any. Normalization happens in `pairing.ts`. */
  pairCode?: string;
}

export function parseLocation(pathname: string, search = "", hash = ""): ParsedLocation {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  const pairMatch = /(?:^|&)pair=([^&]*)/.exec(fragment);
  const pairCode = pairMatch?.[1] ? decodeURIComponent(pairMatch[1]) : undefined;
  return { route: parseRoute(pathname, params), ...(pairCode ? { pairCode } : {}) };
}

function parseRoute(pathname: string, params: URLSearchParams): Route {
  const segments = pathname.split("/").filter((segment) => segment.length > 0).map(decodeSegment);
  const [first, second] = segments;
  if (first === "room" && second) return { name: "room", roomId: second };
  if (first === "settings") return { name: "settings" };
  if (first === "pair") return { name: "pair" };
  if (first === "install") return { name: "install" };
  if (first === "share") {
    const id = params.get("id") ?? "";
    if (id) return { name: "share", id };
    return { name: "share", problem: params.get("missed") === "1" ? "missed" : params.get("refused") === "1" ? "refused" : "failed" };
  }
  if (first === "preview") {
    const path = params.get("path") ?? "";
    const roomId = params.get("room") ?? MAIN_ROOM_ID;
    if (path) return { name: "preview", roomId, path };
  }
  if (segments.length === 0 && params.get("new") === "pickle") return { name: "rooms", newPickle: true };
  if (segments.length === 0 && params.get("new") === "inbox") return { name: "rooms", inbox: true };
  return { name: "rooms" };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case "rooms":
      return route.newPickle ? "/?new=pickle" : route.inbox ? "/?new=inbox" : "/";
    case "room":
      return `/room/${encodeURIComponent(route.roomId)}`;
    case "settings":
      return "/settings";
    case "pair":
      return "/pair";
    case "install":
      return "/install";
    case "preview":
      return `/preview?room=${encodeURIComponent(route.roomId)}&path=${encodeURIComponent(route.path)}`;
    case "share":
      return route.id ? `/share?id=${encodeURIComponent(route.id)}` : `/share?${route.problem ?? "failed"}=1`;
  }
}

/** True when the two routes address the same screen (used to avoid duplicate history entries). */
export function sameRoute(a: Route, b: Route): boolean {
  return routeHref(a) === routeHref(b);
}
