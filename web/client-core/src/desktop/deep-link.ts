/**
 * `picky://` links (`Picky/App/PickyDeepLink.swift`, `PickyAppControlResponder.swift`): in what an agent wrote, in a notice, and
 * from `picky open`. The settings section stays as it was written: the settings page knows its own older names.
 */
import type { ShellWindow } from "../page/protocol";

export type HubWindow = Extract<ShellWindow, { kind: "hub" }>;
export type PickyLink = { kind: "window"; window: HubWindow } | { kind: "pickle"; sessionId: string };

export const LINK_FORMS = "picky://hub, picky://hub/<page>, picky://settings/<section>, picky://inbox/<id>, picky://meeting/<id>, picky://panel/<tab>, or picky://pickle/<session id>";

/** `PickyHubPage.fromDeepLinkPath`. */
const HUB_PAGES: Readonly<Record<string, string>> = {
  dashboard: "dashboard", home: "dashboard", statistics: "statistics", stats: "statistics", guides: "guides", updates: "guides", calendar: "calendar", cron: "calendar",
  plugins: "plugins", extensions: "plugins", integrations: "integrations", services: "integrations", mcp: "integrations", vault: "vault", credentials: "vault",
  memory: "memory", memories: "memory", conversation: "conversation", messages: "conversation", inbox: "inbox", mail: "inbox", reminders: "inbox", reminder: "inbox",
  meetings: "meetings", meeting: "meetings", remote: "remote", "remote-access": "remote", settings: "settings",
};
const PANEL_PAGES: Readonly<Record<string, string>> = { status: "dashboard", messages: "conversation", settings: "settings" };
const SETTINGS_SECTIONS = new Set(["", "index", "general", "accounts", "oauth", "mainAgent", "pickle", "overlayAndNotifications", "notification", "cursorBubbles", "voice", "shortcuts", "tools", "builtinTools"]);
const MARKDOWN_LINK = /\[[^\]]+\]\((picky:\/\/[^\s)]+)\)/;

export function parsePickyLink(value: string): PickyLink | undefined {
  if (!URL.canParse(value.trim())) return undefined;
  const url = new URL(value.trim());
  if (url.protocol !== "picky:") return undefined;
  let path: string[];
  try {
    path = url.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (url.hostname.toLowerCase() === "pickle") return path.length === 1 ? { kind: "pickle", sessionId: path[0]! } : undefined;
  const window = hubWindow(url.hostname.toLowerCase(), path[0] ?? "", url.searchParams.get("t") ?? "");
  return window && { kind: "window", window: { kind: "hub", ...window } };
}

function hubWindow(host: string, first: string, time: string): Omit<HubWindow, "kind"> | undefined {
  switch (host) {
    case "hub": {
      const page = Object.hasOwn(HUB_PAGES, first.toLowerCase()) ? HUB_PAGES[first.toLowerCase()] : undefined;
      if (page) return { page };
      return first === "" ? {} : undefined;
    }
    case "panel": return Object.hasOwn(PANEL_PAGES, first) ? { page: PANEL_PAGES[first]! } : undefined;
    case "settings": return SETTINGS_SECTIONS.has(first) ? { page: "settings", ...(first ? { section: first } : {}) } : undefined;
    // Its name in 0.20.7: links copied then still open it.
    case "reminder":
    case "inbox": return { page: "inbox", ...(first ? { itemId: first } : {}) };
    case "meeting": {
      const atMs = offsetMs(time);
      return { page: "meetings", ...(first ? { itemId: first, ...(atMs === undefined ? {} : { atMs }) } : {}) };
    }
    default: return undefined;
  }
}

/** `mm:ss` or `h:mm:ss`. */
function offsetMs(value: string): number | undefined {
  const match = /^(?:(\d+):)?(\d+):(\d+)$/.exec(value);
  if (!match) return undefined;
  const [hours, minutes, seconds] = [Number(match[1] ?? 0), Number(match[2]), Number(match[3])];
  return seconds < 60 && (match[1] === undefined || minutes < 60) ? ((hours * 60 + minutes) * 60 + seconds) * 1000 : undefined;
}

/** Only `[label](picky://…)`: a bare address in prose may be a quotation. */
export function firstPickyLink(text: string): string | undefined {
  return MARKDOWN_LINK.exec(text)?.[1];
}
