/**
 * Where the Hub is (`PickyHubNavigator`). The state outlives the window's pages, so a tray click, a link and a "see all" button
 * all move the same Hub, and a closed window opens where it was. The Mac's Hub keeps no history: "back" is only ever a
 * dialog's own way back and "Back to setup".
 *
 * A request (scroll to a setting, select a mail) is taken once by the page it is for; its id makes the same link work again.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { HubLink, MeetingTarget } from "./deep-link";
import type { HubPageId } from "./pages";
import { LEAF_GROUP, type SettingsGroup, type SettingsLeaf } from "./settings-targets";

export type StatisticsTab = "rhythm" | "badges" | "hallOfFame" | "usage";
export type StatisticsAnchor = "workPattern" | "pickleRecords" | "planLimits";
export const anchorTab = (anchor: StatisticsAnchor): StatisticsTab => (anchor === "planLimits" ? "usage" : "rhythm");

export interface HubRequests {
  settings: { group: SettingsGroup; leaf?: SettingsLeaf };
  statistics: { tab: StatisticsTab; anchor?: StatisticsAnchor };
  /** The conversation scrolls to the reply written then, or to its end. */
  conversation: { replyDate?: number };
  inbox: { itemId?: string };
  meetings: { target?: MeetingTarget };
  integrations: { styleId: string };
}
export type HubRequest<Page extends keyof HubRequests> = HubRequests[Page] & { id: number };

export interface NavigatorState {
  page: HubPageId;
  isWindowVisible: boolean;
  requests: { [Page in keyof HubRequests]?: HubRequest<Page> };
  /** Set by choosing a page in the sidebar, also the page that is open: it scrolls to its top. */
  scrollReset?: { page: HubPageId; token: number };
  nextId: number;
}

export type NavigatorEvent =
  | { type: "select"; page: HubPageId }
  | { type: "show"; page: HubPageId }
  | { type: "open"; link: HubLink }
  | { type: "showStatistics"; tab?: StatisticsTab; anchor?: StatisticsAnchor }
  | { type: "showSettings"; group?: SettingsGroup; leaf?: SettingsLeaf }
  | { type: "showConversation"; replyDate?: number }
  | { type: "consume"; page: keyof HubRequests; id: number }
  | { type: "windowVisible"; visible: boolean };

/** The first page after launch is the conversation. */
export const INITIAL_NAVIGATOR: NavigatorState = { page: "conversation", isWindowVisible: false, requests: {}, nextId: 1 };

function request<Page extends keyof HubRequests>(state: NavigatorState, page: Page, value: HubRequests[Page]): NavigatorState {
  return { ...state, page, nextId: state.nextId + 1, requests: { ...state.requests, [page]: { ...value, id: state.nextId } } };
}

function open(state: NavigatorState, link: HubLink): NavigatorState {
  switch (link.kind) {
    case "page": return { ...state, page: link.page };
    case "settings": return request(state, "settings", { group: link.group, ...(link.leaf ? { leaf: link.leaf } : {}) });
    case "inbox": return request(state, "inbox", link.itemId === undefined ? {} : { itemId: link.itemId });
    case "meeting": return request(state, "meetings", link.target ? { target: link.target } : {});
    case "githubStyle": return request(state, "integrations", { styleId: link.styleId });
  }
}

export function navigate(state: NavigatorState, event: NavigatorEvent): NavigatorState {
  switch (event.type) {
    case "select": return { ...state, page: event.page, nextId: state.nextId + 1, scrollReset: { page: event.page, token: state.nextId } };
    case "show": return { ...state, page: event.page };
    case "open": return open(state, event.link);
    case "showStatistics": {
      const tab = event.tab ?? (event.anchor ? anchorTab(event.anchor) : "rhythm");
      return request(state, "statistics", { tab, ...(event.anchor ? { anchor: event.anchor } : {}) });
    }
    case "showSettings": return request(state, "settings", { group: event.leaf ? LEAF_GROUP[event.leaf] : (event.group ?? "general"), ...(event.leaf ? { leaf: event.leaf } : {}) });
    case "showConversation": return request(state, "conversation", event.replyDate === undefined ? {} : { replyDate: event.replyDate });
    case "consume": {
      if (state.requests[event.page]?.id !== event.id) return state;
      const { [event.page]: _, ...requests } = state.requests;
      return { ...state, requests };
    }
    case "windowVisible": return state.isWindowVisible === event.visible ? state : { ...state, isWindowVisible: event.visible };
  }
}

/** Whether the statistics are read again every 30 seconds. */
export const refreshesStatistics = ({ isWindowVisible, page }: NavigatorState): boolean => isWindowVisible && (page === "dashboard" || page === "statistics");
/** Whether a page's running work (a timer, a watch) goes on: only on the open page of a window on screen. */
export const isPageActive = (state: NavigatorState, page: HubPageId): boolean => state.isWindowVisible && state.page === page;

/** Pages in the window: built on the first visit, then kept (`PickyHubPageMountLifecycle`). */
export function mountedPages(mounted: ReadonlySet<HubPageId>, page: HubPageId): ReadonlySet<HubPageId> {
  return mounted.has(page) ? mounted : new Set([...mounted, page]);
}

export interface HubNavigator {
  state: ReadonlySignal<NavigatorState>;
  send(event: NavigatorEvent): void;
}

export function createNavigator(initial: Partial<NavigatorState> = {}): HubNavigator {
  const state = signal<NavigatorState>({ ...INITIAL_NAVIGATOR, ...initial });
  return { state, send: (event) => { state.value = navigate(state.peek(), event); } };
}
