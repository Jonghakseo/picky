/**
 * The Hub's window (`PickyHubRootView`): the sidebar, the pages, and one dialog over both. The page that hosts it holds the
 * navigator and the modal host, so both outlive the window's drawing.
 */
import type { ComponentChildren, JSX } from "preact";
import { memo } from "../../memo";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { hubTokens } from "../../desktop/tokens/hub";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { commandKey } from "../../text-box/keys";
import { HubContext } from "../components/environment";
import { HubModalLayer } from "../components/modal";
import { contentWidth, stacksRows } from "../model/layout";
import type { ModalHost } from "../model/modal-host";
import { isPageActive, mountedPages, refreshesStatistics, type HubNavigator } from "../model/navigator";
import { HUB_PAGES, type HubPageId } from "../model/pages";
import { STATISTICS_REFRESH_MS } from "../constants";
import { markInput } from "./focus";
import type { HubPageEntry, HubPageRegistry } from "./registry";
import { HubSidebar, type HubSidebarProps } from "./Sidebar";

export interface HubWindowProps {
  navigator: HubNavigator;
  modals: ModalHost;
  pages: HubPageRegistry;
  sidebar: Omit<HubSidebarProps, "navigator">;
  /** Also the page's `--hud-font-scale`, which the hosting page sets on the root element: the type tokens are computed there. */
  fontScale: number;
  mainAgentName: string;
  /** Setup in the place of the pages while it is not finished (`PickyHubOnboardingShell`). Settings and guides stay reachable. */
  onboarding?: () => ComponentChildren;
  /** Ctrl+W, and Command+W for a developer on a Mac. The shell hides the window. */
  onClose?: () => void;
  /** Every 30 seconds, and at once, while the dashboard or the statistics are in view. */
  onRefreshStatistics?: () => void;
}

/** Drawn again only when it comes, goes, or becomes (in)active: a hidden page does not pay for the open one. */
const Page = memo(function Page({ entry, isActive, navigator }: { entry: HubPageEntry; isActive: boolean; navigator: HubNavigator }): JSX.Element {
  const { component: Component } = entry;
  return <Component isActive={isActive} navigator={navigator} />;
});

function PageHost({ page, entry, isSelected, navigator }: { page: HubPageId; entry: HubPageEntry; isSelected: boolean; navigator: HubNavigator }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const { scrollReset } = navigator.state.value;
  useLayoutEffect(() => { if (scrollReset?.page === page && !entry.ownsScrolling) box.current!.scrollTop = 0; }, [scrollReset]);
  return <div ref={box} class="hb-page" id={`hub-page-${page}`} data-scrolls={!entry.ownsScrolling || undefined} {...(isSelected ? {} : { "data-hidden": "", inert: true, "aria-hidden": "true" })}><Page entry={entry} isActive={isPageActive(navigator.state.value, page)} navigator={navigator} /></div>;
}

function usePageWidth(): [(node: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(hubTokens.layout.defaultWindowSize.width - hubTokens.layout.sidebarWidth);
  const observer = useMemo(() => new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width)), []);
  return [useMemo(() => (node) => {
    observer.disconnect();
    if (!node) return;
    setWidth(node.clientWidth);
    observer.observe(node);
  }, []), width];
}

export function HubWindow({ navigator, modals, pages, sidebar, fontScale, mainAgentName, onboarding, onClose, onRefreshStatistics }: HubWindowProps): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const state = navigator.state.value;
  const visited = useRef<ReadonlySet<HubPageId>>(new Set());
  visited.current = mountedPages(visited.current, state.page);
  const [pageArea, pageWidth] = usePageWidth();
  const width = contentWidth(pageWidth);
  const environment = useMemo(() => ({ fontScale, contentWidth: width, mainAgentName, modals }), [fontScale, width, mainAgentName, modals]);

  useEffect(() => markInput(root.current!), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // The letter the layout types, and the key's place where it types none (the Korean input source): not Ctrl+Z of a French keyboard.
      if (commandKey(event) !== "w" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // A closed window has no open dialog when it comes back.
  useEffect(() => { if (!state.isWindowVisible) modals.dismiss(); }, [state.isWindowVisible]);
  const refreshes = refreshesStatistics(state);
  const refresh = useRef(onRefreshStatistics);
  refresh.current = onRefreshStatistics;
  useEffect(() => {
    if (!refreshes) return;
    refresh.current?.();
    const timer = setInterval(() => refresh.current?.(), STATISTICS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshes]);

  const isInSetup = onboarding !== undefined;
  const workspace = (
    <div class="hb-workspace">
      <HubSidebar navigator={navigator} {...sidebar} />
      <main class="hb-pages" ref={pageArea} data-stacked={stacksRows(width, fontScale) || undefined}>
        {HUB_PAGES.filter((page) => visited.current.has(page) && pages[page]).map((page) => <PageHost key={page} page={page} entry={pages[page]!} isSelected={page === state.page} navigator={navigator} />)}
      </main>
    </div>
  );
  return (
    <HubContext.Provider value={environment}>
      <div ref={root} class="hb">
        <HubModalLayer host={modals}>
          {isInSetup && state.page !== "settings" && state.page !== "guides" ? <div class="hb-setup">{onboarding()}</div> : (
            <>
              {isInSetup && <div class="hb-back-to-setup"><button type="button" class="hb-focus" onClick={() => navigator.send({ type: "showConversation" })}><Icon name="arrow.left" size={14} />{t("onboarding.backToSetup")}</button></div>}
              {workspace}
            </>
          )}
        </HubModalLayer>
      </div>
    </HubContext.Provider>
  );
}
