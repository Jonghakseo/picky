/** `picky://` links the Hub answers (`PickyDeepLink`, Picky/App/PickyDeepLink.swift). */
import { pageForLink, type HubPageId } from "./pages";
import type { SettingsGroup, SettingsLeaf } from "./settings-targets";

export interface MeetingTarget {
  meetingId: string;
  atMs?: number;
}

export type HubLink =
  | { kind: "page"; page: HubPageId }
  | { kind: "settings"; group: SettingsGroup; leaf?: SettingsLeaf }
  | { kind: "inbox"; itemId?: string }
  | { kind: "meeting"; target?: MeetingTarget }
  /** Integrations with the editor of one response style: a pull request's popover asks for it, no address names it. */
  | { kind: "githubStyle"; styleId: string };

/** `CompanionPanelSettingsRoute.fromDeepLinkPath` with `PickyHubSettingsGroup.hosting`: the group that has the route's controls now. */
const SETTINGS_ROUTES: Record<string, { group: SettingsGroup; leaf?: SettingsLeaf }> = {
  "": { group: "general" },
  index: { group: "general" },
  general: { group: "general" },
  accounts: { group: "agents" },
  oauth: { group: "agents" },
  mainAgent: { group: "agents" },
  pickle: { group: "workspace" },
  overlayAndNotifications: { group: "overlay" },
  notification: { group: "privacy", leaf: "notifications" },
  cursorBubbles: { group: "overlay", leaf: "cursorBubbles" },
  voice: { group: "voice" },
  shortcuts: { group: "voice" },
  tools: { group: "advanced", leaf: "builtinTools" },
  builtinTools: { group: "advanced", leaf: "builtinTools" },
};

/** `mm:ss` or `h:mm:ss` in milliseconds. */
export function offsetMs(value: string): number | undefined {
  const parts = value.split(":");
  if ((parts.length !== 2 && parts.length !== 3) || !parts.every((part) => /^\+?\d+$/.test(part))) return undefined;
  const numbers = parts.map(Number);
  const [hours, minutes, seconds] = numbers.length === 2 ? [0, numbers[0]!, numbers[1]!] : [numbers[0]!, numbers[1]!, numbers[2]!];
  if (seconds >= 60 || (numbers.length === 3 && minutes >= 60)) return undefined;
  return ((hours * 60 + minutes) * 60 + seconds) * 1_000;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export const isPickyLink = (url: string): boolean => /^picky:/i.test(url);

/** What a link asks for; undefined for another scheme or a target the Hub does not know. An unknown `picky://` link still is Picky's: no browser gets it. */
export function parseHubLink(url: string): HubLink | undefined {
  const match = /^picky:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(url);
  if (!match) return undefined;
  const host = match[1]!.toLowerCase();
  const first = decoded(match[2]!.split("/").find((part) => part !== "") ?? "");
  switch (host) {
    case "panel":
      if (first === "status") return { kind: "page", page: "dashboard" };
      if (first === "messages") return { kind: "page", page: "conversation" };
      return first === "settings" ? { kind: "settings", group: "general" } : undefined;
    case "settings":
      return Object.hasOwn(SETTINGS_ROUTES, first) ? { kind: "settings", ...SETTINGS_ROUTES[first]! } : undefined;
    // The inbox was called reminders in 0.20.7 and 0.20.8-beta.1; links copied then keep opening it.
    case "inbox":
    case "reminder":
      return { kind: "inbox", ...(first === "" ? {} : { itemId: first }) };
    case "meeting": {
      if (first === "") return { kind: "meeting" };
      const time = new URLSearchParams(match[3] ?? "").get("t");
      const atMs = time === null ? undefined : offsetMs(time);
      return { kind: "meeting", target: { meetingId: first, ...(atMs === undefined ? {} : { atMs }) } };
    }
    case "hub": {
      const page = pageForLink(first);
      if (page === "inbox") return { kind: "inbox" };
      if (page === "meetings") return { kind: "meeting" };
      return page && { kind: "page", page };
    }
    default:
      return undefined;
  }
}

/** The first `[label](picky://...)` link of an assistant message. A bare address in prose never navigates. */
export function firstMarkdownLink(text: string): string | undefined {
  return /\[[^\]]+\]\((picky:\/\/[^\s)]+)\)/.exec(text)?.[1];
}

export const inboxItemLink = (id: string): string => `picky://inbox/${encodeURIComponent(id)}`;
