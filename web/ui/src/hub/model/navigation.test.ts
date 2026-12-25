/** Where links lead and what stays on the page (`PickyHubNavigator`, `PickyDeepLink`, `PickyHubPageMountLifecycle`). */
import { describe, expect, it } from "vitest";
import { firstMarkdownLink, inboxItemLink, isPickyLink, offsetMs, parseHubLink } from "./deep-link";
import { createNavigator, INITIAL_NAVIGATOR, isPageActive, mountedPages, navigate, refreshesStatistics, type NavigatorState } from "./navigator";
import { HUB_PAGES, pageForLink, SIDEBAR_PAGES } from "./pages";
import { activeGroup, LEAF_GROUP, SETTINGS_GROUPS } from "./settings-targets";

const open = (url: string, from: NavigatorState = INITIAL_NAVIGATOR): NavigatorState => navigate(from, { type: "open", link: parseHubLink(url)! });

describe("pages", () => {
  // parity: P10-192
  it("start at the conversation, and the dashboard has no row of its own", () => {
    expect(INITIAL_NAVIGATOR.page).toBe("conversation");
    expect(SIDEBAR_PAGES).toEqual(["conversation", "inbox", "meetings", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "settings"]);
    expect(HUB_PAGES).toHaveLength(13);
  });

  // parity: P10-193, P12-141
  it("are built on the first visit and then kept", () => {
    const first = mountedPages(new Set(), "conversation");
    const second = mountedPages(first, "settings");
    expect([...second]).toEqual(["conversation", "settings"]);
    expect(mountedPages(second, "conversation")).toBe(second);
  });

  // parity: P10-191, P10-201
  it("work only while open in a window on screen", () => {
    const state = { ...INITIAL_NAVIGATOR, page: "statistics", isWindowVisible: true } as const;
    expect(refreshesStatistics(state)).toBe(true);
    expect(refreshesStatistics({ ...state, page: "dashboard" })).toBe(true);
    expect(refreshesStatistics({ ...state, page: "inbox" })).toBe(false);
    expect(refreshesStatistics({ ...state, isWindowVisible: false })).toBe(false);
    expect([isPageActive(state, "statistics"), isPageActive(state, "inbox"), isPageActive({ ...state, isWindowVisible: false }, "statistics")]).toEqual([true, false, false]);
  });

  // parity: P10-195, P11-292
  it("scroll to the top each time they are chosen, also the open one, and not when a link shows them", () => {
    const once = navigate(INITIAL_NAVIGATOR, { type: "select", page: "conversation" });
    const twice = navigate(once, { type: "select", page: "conversation" });
    expect(once.scrollReset?.page).toBe("conversation");
    expect(twice.scrollReset?.token).not.toBe(once.scrollReset?.token);
    expect(navigate(twice, { type: "show", page: "inbox" }).scrollReset).toBe(twice.scrollReset);
  });
});

describe("links", () => {
  // parity: P10-196
  it("open a page by its name or an older one", () => {
    const names = { home: "dashboard", stats: "statistics", cron: "calendar", mcp: "integrations", mail: "inbox", "remote-access": "remote", Credentials: "vault", extensions: "plugins", updates: "guides", memories: "memory", messages: "conversation" };
    for (const [name, page] of Object.entries(names)) expect(open(`picky://hub/${name}`).page, name).toBe(page);
    expect(open("picky://hub").page).toBe("dashboard");
    expect(open("picky://panel/status").page).toBe("dashboard");
    expect(open("PICKY://panel/messages", { ...INITIAL_NAVIGATOR, page: "vault" }).page).toBe("conversation");
    for (const unknown of ["picky://hub/nowhere", "picky://panel/x", "picky://settings/x", "picky://else/a", "https://example.com"]) expect(parseHubLink(unknown), unknown).toBeUndefined();
    expect(pageForLink("nowhere")).toBeUndefined();
    // An unknown address of ours still never reaches a browser.
    expect([isPickyLink("picky://else/a"), isPickyLink("https://example.com")]).toEqual([true, false]);
  });

  // parity: P10-197, P10-198, P19-065, P19-066
  it("lead to the settings group that has the control now, and to the control itself", () => {
    const target = (route: string): unknown => { const { id: _, ...request } = open(`picky://settings/${route}`).requests.settings!; return request; };
    expect(target("accounts")).toEqual({ group: "agents" });
    expect(target("mainAgent")).toEqual({ group: "agents" });
    expect(target("voice")).toEqual({ group: "voice" });
    expect(target("shortcuts")).toEqual({ group: "voice" });
    expect(target("pickle")).toEqual({ group: "workspace" });
    expect(target("overlayAndNotifications")).toEqual({ group: "overlay" });
    expect(target("cursorBubbles")).toEqual({ group: "overlay", leaf: "cursorBubbles" });
    expect(target("notification")).toEqual({ group: "privacy", leaf: "notifications" });
    expect(target("tools")).toEqual({ group: "advanced", leaf: "builtinTools" });
    for (const route of ["", "index", "general"]) expect(target(route), route).toEqual({ group: "general" });
    expect(target("oauth")).toEqual({ group: "agents" });
    expect(target("builtinTools")).toEqual({ group: "advanced", leaf: "builtinTools" });
    for (const [leaf, group] of Object.entries(LEAF_GROUP)) expect(navigate(INITIAL_NAVIGATOR, { type: "showSettings", leaf: leaf as keyof typeof LEAF_GROUP }).requests.settings).toMatchObject({ group, leaf });
  });

  // parity: P10-198, P11-291
  it("work again after the page has taken the last one", () => {
    const navigator = createNavigator();
    navigator.send({ type: "open", link: parseHubLink("picky://settings/tools")! });
    const first = navigator.state.value.requests.settings!;
    navigator.send({ type: "consume", page: "settings", id: first.id });
    expect(navigator.state.value.requests.settings).toBeUndefined();
    navigator.send({ type: "open", link: parseHubLink("picky://settings/tools")! });
    const second = navigator.state.value.requests.settings!;
    expect(second.id).not.toBe(first.id);
    // A page that is late does not take away a newer request.
    navigator.send({ type: "consume", page: "settings", id: first.id });
    expect(navigator.state.value.requests.settings).toBe(second);
  });

  // parity: P10-199, P19-067, P19-068
  it("select one inbox item, or a meeting and a time in it", () => {
    expect(open("picky://inbox/a%2Fb").requests.inbox).toMatchObject({ itemId: "a/b" });
    expect(open("picky://reminder/x").page).toBe("inbox");
    expect(open("picky://hub/inbox").requests.inbox?.itemId).toBeUndefined();
    expect(open("picky://meeting/m_1?t=04:12").requests.meetings).toMatchObject({ target: { meetingId: "m_1", atMs: 252_000 } });
    expect(open("picky://meeting/m_1?t=soon").requests.meetings?.target).toEqual({ meetingId: "m_1" });
    expect(parseHubLink(inboxItemLink("a/b c"))).toEqual({ kind: "inbox", itemId: "a/b c" });
    expect([offsetMs("1:02:03"), offsetMs("90:00"), offsetMs("1:60"), offsetMs("1:61:00"), offsetMs("12"), offsetMs(":30")]).toEqual([3_723_000, 5_400_000, undefined, undefined, undefined, undefined]);
  });

  // parity: P10-200
  it("choose a statistics tab by its anchor, and a reply in the conversation", () => {
    const statistics = (event: object): unknown => navigate(INITIAL_NAVIGATOR, { type: "showStatistics", ...event }).requests.statistics;
    expect(statistics({})).toMatchObject({ tab: "rhythm" });
    expect(statistics({ anchor: "planLimits" })).toMatchObject({ tab: "usage", anchor: "planLimits" });
    expect(statistics({ tab: "badges" })).toMatchObject({ tab: "badges" });
    expect(navigate(INITIAL_NAVIGATOR, { type: "showConversation", replyDate: 7 })).toMatchObject({ page: "conversation", requests: { conversation: { replyDate: 7 } } });
  });

  it("navigate from an answer only when they are written as a Markdown link", () => {
    expect(firstMarkdownLink("See [voice](picky://settings/voice) or [x](picky://hub/x).")).toBe("picky://settings/voice");
    expect(firstMarkdownLink("Type picky://settings/voice there")).toBeUndefined();
  });
});

describe("the badge of the group being read", () => {
  // parity: P11-290
  it("is the last one whose heading passed under the badges, and the first one at the top", () => {
    const offsets = Object.fromEntries(SETTINGS_GROUPS.map((group, index) => [group, index * 500 - 700]));
    expect(activeGroup(offsets, 117)).toBe("agents");
    expect(activeGroup({ ...offsets, voice: 117 }, 117)).toBe("voice");
    expect(activeGroup({ general: 300, agents: 900 }, 117)).toBe("general");
    expect(activeGroup({}, 117)).toBeUndefined();
  });
});
