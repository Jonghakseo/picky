/**
 * The Hub's pages by name. A package that adds a page gives `HubWindow` one more entry; nothing here changes.
 *
 * A page is built on its first visit and then kept, hidden, with its scroll place, folds and typed text. While hidden it is inert
 * and `isActive` is false: timers and loading belong behind it (`pickyHubTaskWhileActive`).
 */
import type { ComponentType } from "preact";
import type { HubNavigator, HubRequest, HubRequests } from "../model/navigator";
import type { HubPageId } from "../model/pages";

export interface HubPageProps {
  /** The page is open in a window that is on screen. */
  isActive: boolean;
  navigator: HubNavigator;
}

export interface HubPageEntry {
  component: ComponentType<HubPageProps>;
  /** The page scrolls by itself (conversation, inbox). Without it the window gives it a scroll area. */
  ownsScrolling?: boolean;
}

export type HubPageRegistry = Partial<Record<HubPageId, HubPageEntry>>;

/** Takes a page's waiting request, once. Call it in an effect that watches `navigator.state`. */
export function takeRequest<Page extends keyof HubRequests>(navigator: HubNavigator, page: Page): HubRequest<Page> | undefined {
  const request = navigator.state.peek().requests[page] as HubRequest<Page> | undefined;
  if (request) navigator.send({ type: "consume", page, id: request.id });
  return request;
}
