/**
 * The Hub on fixture data. `?scene=` picks what is drawn: `hub` with `&page=`, `gallery`, `parts`, or a part of the Mac's render gallery;
 * without one the page lists them. `theme`, `lang` and `scale` go in the address too.
 */
import { computed } from "@preact/signals";
import { render, type JSX } from "preact";
import "../../src/styles/tokens.css";
import "../../src/styles/desktop-tokens.css";
import "../../src/styles/desktop-fonts.css";
import "../../src/hub/hub.css";
import "./page.css";
import { HubContext } from "../../src/hub/components/environment";
import { HubModalLayer } from "../../src/hub/components/modal";
import { HubColumn, HubPageHeader } from "../../src/hub/components/states";
import { parseHubLink } from "../../src/hub/model/deep-link";
import { createModalHost } from "../../src/hub/model/modal-host";
import { createNavigator } from "../../src/hub/model/navigator";
import { HUB_PAGES, PAGE_TITLE_KEY, type HubPageId } from "../../src/hub/model/pages";
import { markInput } from "../../src/hub/shell/focus";
import { HubWindow } from "../../src/hub/shell/HubWindow";
import type { HubPageEntry, HubPageRegistry } from "../../src/hub/shell/registry";
import { usePlatformStrings } from "../../src/desktop/platform-strings";
import { setLocale, t, type Locale } from "../../src/i18n";
import { calls, sidebar, sidebarActions } from "./fixture";
import { Gallery } from "./gallery";
import { GalleryParts } from "./gallery-parts";
import { pageScenes, partScenes } from "./scenes";
import { onboardingSlot } from "./scenes-hub-onboarding";
import { expose } from "./expose";

const query = new URLSearchParams(location.search);
const fontScale = Number(query.get("scale") ?? 1);
const root = document.documentElement;
const locale = (query.get("lang") ?? "ko") as Locale;
usePlatformStrings();
setLocale(locale);
root.lang = locale;
root.dataset.theme = query.get("theme") ?? "light";
root.style.setProperty("--hud-font-scale", String(fontScale));

const navigator = createNavigator({ page: (query.get("page") ?? "conversation") as HubPageId, isWindowVisible: true });
const modals = createModalHost();
expose({ harness: { calls, navigator, modals, sidebar, open: (url: string) => { const link = parseHubLink(url); if (link) navigator.send({ type: "open", link }); return Boolean(link); } } });

/** A page that no package has brought yet: its title, and enough below it to scroll. */
const standIn = (page: HubPageId): HubPageEntry => ({
  component: ({ isActive }) => <HubColumn><HubPageHeader title={t(PAGE_TITLE_KEY[page])} subtitle="" /><input aria-label="Typed text" /><p class="activity">{isActive ? "active" : "waiting"}</p>{query.has("tall") && <div style={{ height: "3000px" }} />}</HubColumn>,
});
/**
 * `&plain=inbox,statistics` (or `all`) keeps the stand-in for those pages. A real page takes what another page asked of it at once, so
 * a check of the asking page could not see it; and the window's own checks should not depend on what any page draws.
 */
const plain = new Set((query.get("plain") ?? "").split(","));
const pages: HubPageRegistry = Object.fromEntries(HUB_PAGES.map((page) => [page, plain.has("all") || plain.has(page) ? standIn(page) : pageScenes[page] ?? standIn(page)]));

const shown = computed(() => sidebar.value);
function Hub(): JSX.Element {
  const slot = onboardingSlot();
  return (
    <HubWindow
      navigator={navigator} modals={modals} pages={pages} sidebar={{ ...shown.value, actions: sidebarActions }} fontScale={fontScale} mainAgentName={query.get("agent") ?? "Picky"}
      onClose={() => calls.push(["close"])} onRefreshStatistics={() => calls.push(["refreshStatistics"])} {...(slot ? { onboarding: slot } : query.has("setup") ? { onboarding: () => <p id="setup">Setup</p> } : {})}
    />
  );
}

/** A part outside the window, in its colors and with its dialogs. */
function Alone({ children }: { children: JSX.Element }): JSX.Element {
  const contentWidth = Number(query.get("width") ?? 780);
  return <HubContext.Provider value={{ fontScale, contentWidth, mainAgentName: "Picky", modals }}><div class="hb" ref={(node) => { if (node && !node.dataset.marked) { node.dataset.marked = ""; markInput(node); } }}><HubModalLayer host={modals}>{children}</HubModalLayer></div></HubContext.Provider>;
}

function List(): JSX.Element {
  const links = [...HUB_PAGES.map((page) => `hub&page=${page}`), "gallery", "parts", ...Object.keys(partScenes)];
  return <ul class="scenes">{links.map((link) => <li key={link}><a href={`?scene=${link}`}>{link}</a> <a href={`?scene=${link}&theme=dark`}>dark</a> <a href={`?scene=${link}&lang=en`}>en</a></li>)}</ul>;
}

function scene(name: string | null): JSX.Element {
  if (name === null) return <List />;
  if (name === "hub") return <Hub />;
  return <Alone>{name === "gallery" ? <Gallery /> : name === "parts" ? <GalleryParts /> : partScenes[name]!()}</Alone>;
}

void Promise.all(["400 14px 'Pretendard Variable'", "600 14px 'Pretendard Variable'", "400 12px D2Coding", "700 12px D2Coding"].map((font) => document.fonts.load(font))).then(() => {
  render(scene(query.get("scene")), document.getElementById("root")!);
  requestAnimationFrame(() => requestAnimationFrame(() => { root.dataset.ready = "yes"; }));
});
