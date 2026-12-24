/** The Hub's destinations (`PickyHubPage`, Picky/Hub/PickyHubPage.swift). */
import type { SymbolName } from "../../icon/Icon";

/** Declaration order is the sidebar order. */
export const HUB_PAGES = ["conversation", "inbox", "meetings", "dashboard", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "settings"] as const;
export type HubPageId = (typeof HUB_PAGES)[number];

/** The dashboard has no row: the wordmark above the list opens it. */
export const SIDEBAR_PAGES: readonly HubPageId[] = HUB_PAGES.filter((page) => page !== "dashboard");

export const PAGE_TITLE_KEY: Record<HubPageId, string> = {
  conversation: "hub.nav.conversation",
  inbox: "hub.nav.inbox",
  meetings: "hub.nav.meetings",
  dashboard: "hub.nav.dashboard",
  guides: "hub.nav.guides",
  statistics: "hub.nav.statistics",
  plugins: "hub.nav.plugins",
  integrations: "hub.nav.integrations",
  vault: "hub.nav.vault",
  memory: "hub.nav.memory",
  calendar: "hub.nav.calendar",
  remote: "hub.nav.remote",
  settings: "hub.nav.settings",
};

export const PAGE_ICON: Record<HubPageId, SymbolName> = {
  conversation: "bubble.left",
  inbox: "envelope",
  meetings: "waveform",
  dashboard: "square.grid.2x2",
  guides: "book",
  statistics: "chart.line.uptrend.xyaxis",
  plugins: "powerplug",
  integrations: "point.3.connected.trianglepath.dotted",
  vault: "key.horizontal",
  memory: "brain",
  calendar: "calendar",
  remote: "iphone.radiowaves.left.and.right",
  settings: "slider.horizontal.3",
};

const LINK_NAMES: Record<HubPageId, readonly string[]> = {
  dashboard: ["dashboard", "home", ""],
  statistics: ["statistics", "stats"],
  guides: ["guides", "updates"],
  calendar: ["calendar", "cron"],
  plugins: ["plugins", "extensions"],
  integrations: ["integrations", "services", "mcp"],
  vault: ["vault", "credentials"],
  memory: ["memory", "memories"],
  conversation: ["conversation", "messages"],
  inbox: ["inbox", "mail", "reminders", "reminder"],
  meetings: ["meetings", "meeting"],
  remote: ["remote", "remote-access"],
  settings: ["settings"],
};

/** The page `picky://hub/<name>` means. */
export function pageForLink(name: string): HubPageId | undefined {
  return HUB_PAGES.find((page) => LINK_NAMES[page].includes(name.toLowerCase()));
}
