/** What the catalog offers and what may be done with it (`PickyHubPluginCatalogTests`, `CuratedPluginInstallerTests`, `PickySkillInstallerTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import copy from "../../../i18n/hub/plugins.json";
import { currentLocale, setLocale, t } from "../../i18n";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { createPluginHost, type PluginDisk } from "../../../tools/hub-harness/plugin-host";
import type { PackageConflict } from "./model/catalog";
import { dashboardPicks, filterItems, messageOf, metaLine, recommendedCards, recommendedCategories, statusExplanation, statusLabel, type PluginItem } from "./model/item";
import { noticeAction, noticeActionTitle, noticeAttention, noticeHeading, notices, noticeStep, type RecommendationNotice } from "./model/recommendation";
import { pluginItems, type PluginsState } from "./model/state";
import type { PluginResource } from "./model/types";
import { kindSummary, updatesCard, versionText } from "./model/updates";
import { addPluginStrings } from "./strings";

beforeEach(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
  addPluginStrings();
});

const root = path.join(process.cwd(), "..");
const NPM = "npm:@ryan_nookpi/pi-";
interface Given extends Partial<PluginDisk>, Partial<Pick<PluginsState, "pending" | "errors" | "successes" | "listing" | "updated" | "mainAgentName">> {
  installed?: string[];
}
/** The page's state on the Host's own answers for this disk and these cards. */
const state = ({ installed = [], pending = {}, errors = {}, successes = {}, listing = { resources: [] }, updated = [], mainAgentName = "Picky", ...disk }: Given = {}): PluginsState => ({
  host: createPluginHost({ packages: installed.map((name) => NPM + name), language: currentLocale(), activity: { busy: Object.keys(pending), failed: Object.keys(errors), succeeded: Object.keys(successes) }, ...disk }).host.value,
  mainAgentName, isCheckingUpdates: false, hasCheckedUpdates: true, listing, isListing: false, hasListed: true, folders: [], pending, leaving: [], busyResources: [], errors, successes, resourceErrors: {}, updated, kind: "extension", query: "", collapsed: new Set(),
});
const items = (part?: Given): PluginItem[] => pluginItems(state(part));
const find = (list: readonly PluginItem[], id: string): PluginItem => list.find((item) => item.id === id)!;
const conflict = (source: string, part: Partial<PackageConflict> = {}): PackageConflict => ({ source, kind: "tool", name: "x", ownerPath: "/other", ...part });
type Row = PluginDisk["bundled"][number];
const row = (name: string, part: Partial<Row> = {}): Row => ({ name, kind: "skill", state: "notInstalled", ...part });

describe("the list", () => {
  // parity: P09-002, P10-113
  it("puts what ships with Picky first, one entry each, and leaves out what this build lacks", () => {
    expect(pluginItems({ ...state(), host: { conflicts: [] } })).toEqual([]);
    const listed = items({ bundled: [row("picky-auto-delivery", { kind: "feature" }), row("picky-pdf"), row("picky-cli", { state: "bundleMissing" }), row("picky-handoff", { kind: "extension" })] });
    expect(listed.slice(0, 4).map(({ id, kind }) => [id, kind])).toEqual([["picky-handoff", "extension"], ["picky-pdf", "skill"], ["picky-auto-delivery", "extension"], ["ask-user-question", "extension"]]);
    expect(listed.slice(0, 3).map(metaLine)).toEqual(["Task management \u00b7 Picky", "Content \u00b7 Picky", "Task management \u00b7 Picky"]);
    expect(listed.slice(0, 3).every(({ isInstalled }) => !isInstalled)).toBe(true);
  });

  // parity: P09-220
  it("has the Mac's copy in both languages, also for keys the builds cannot see", () => {
    const catalog = JSON.parse(readFileSync(path.join(root, "Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
    const { $comment: _, ...entries } = copy as Record<string, any>;
    for (const [key, text] of Object.entries(entries)) for (const locale of ["ko", "en"]) expect(text[locale], key).toBe(catalog[key].localizations[locale].stringUnit.value);
    for (const locale of ["ko", "en"] as const) {
      setLocale(locale);
      for (const key of [...PLUGIN_CATALOG.plugins.flatMap(({ title, description, useCases, setup }) => [title, description, ...useCases, ...(setup ? [setup] : [])]), ...PLUGIN_CATALOG.categories.map(({ title }) => title), ...PLUGIN_CATALOG.recommendations.map(({ reason }) => reason)]) expect(t(key), key).not.toBe(key);
    }
  });

  // parity: P09-005
  it("calls the main agent by its name where the text names it", () => {
    const bundled = [row("picky-device"), row("picky-cli")];
    expect(find(items({ bundled, mainAgentName: "Lumi" }), "picky-device").summary).toContain("Lumi");
    expect(find(items({ bundled, mainAgentName: "Lumi" }), "picky-cli").summary).toBe(find(items({ bundled }), "picky-cli").summary);
  });

  // parity: P09-006
  it("shows a retired plugin only to people who have it, and never installs it", () => {
    const shown = (part: Given) => filterItems(items(part), { query: "" }).map(({ id }) => id);
    for (const { plugin } of PLUGIN_CATALOG.recommendations) expect(shown({})).not.toContain(plugin);
    expect(shown({ installed: ["extension-auto-name"] })).toContain("auto-name");
    expect(shown({ pending: { "auto-name": {} } })).toContain("auto-name");
    expect(shown({ errors: { "auto-name": "no" } })).toContain("auto-name");
    expect(find(items(), "auto-name").canInstall).toBe(false);
  });

  // parity: P09-007
  it("never offers cron, which cannot be removed either", () => {
    for (const installed of [[], ["extension-cron"]]) expect(filterItems(items({ installed }), { query: "" }).some(({ id }) => id === "cron")).toBe(false);
    expect(find(items({ installed: ["extension-cron"] }), "cron").canRemove).toBe(false);
  });

  // parity: P09-008, P09-009
  it("offers one language edition, and stays with the one that is installed", () => {
    const offered = (part?: Given) => filterItems(items(part), { query: "" }).map(({ id }) => id).filter((id) => id.startsWith("rigorous"));
    expect(offered()).toEqual(["rigorous-engineering-en"]);
    setLocale("ko");
    expect(offered()).toEqual(["rigorous-engineering-ko"]);
    expect(offered({ installed: ["skill-rigorous-engineering-en"] })).toEqual(["rigorous-engineering-en"]);
    expect(offered({ errors: { "rigorous-engineering-en": "no" } })).toEqual(["rigorous-engineering-en"]);
    expect(find(items(), "rigorous-engineering-en").canInstall).toBe(false);
  });

  // parity: P09-010
  it("picks four for the dashboard: the missing ones first, and a used card keeps its place", () => {
    const picks = (part?: Given) => dashboardPicks(items(part)).map(({ id }) => id);
    expect(picks()).toEqual(["web-access", "excalidraw", "vcc-ko", "clipboard"]);
    expect(picks({ installed: ["extension-web-access"] })).toEqual(["excalidraw", "vcc-ko", "clipboard", "web-access"]);
    expect(picks({ installed: ["extension-web-access"], successes: { "web-access": "Installed" } })[0]).toBe("web-access");
  });

  // parity: P09-077, P11-268
  it("searches words, category, provider and command, and offers categories that have a card", () => {
    const ids = (query: string) => filterItems(items(), { query }).map(({ id }) => id);
    expect(ids("  SESSION_RECALL ")).toEqual(["vcc-ko"]);
    expect(ids("research")).toContain("web-access");
    expect(ids("@ryan_nookpi").length).toBeGreaterThan(8);
    expect(recommendedCategories(items(), "extension", PLUGIN_CATALOG.categories).map(({ id }) => id)).toEqual(["development", "research", "taskManagement", "content"]);
    expect(recommendedCategories(items({ installed: ["extension-web-access"] }), "extension", PLUGIN_CATALOG.categories).map(({ id }) => id)).not.toContain("research");
  });
});

describe("one plugin", () => {
  // parity: P10-114, P09-014, P19-181
  it("says what state a bundled plugin is in, and never touches a folder that is the user's", () => {
    const bundled = (part: Partial<Row>) => find(items({ bundled: [row("picky-cli", part)] }), "picky-cli");
    const all = (["notInstalled", "installed", "outdated", "legacySymlink"] as const).map((name) => bundled({ state: name }));
    expect(all.map(statusLabel)).toEqual(["Not installed", "Installed", "Update available", t("status.extensions.badge.legacySymlink")]);
    expect(all.map((item) => item.canInstall)).toEqual([true, false, false, true]);
    expect(all.map((item) => item.canRemove)).toEqual([false, true, true, false]);
    const own = [bundled({ state: "developerOverride", target: "/dev/cli" }), bundled({ state: "conflict", reason: "someone else's" })];
    expect(own.map((item) => [item.canInstall, item.canRemove])).toEqual([[false, false], [false, false]]);
    expect(own.map(statusExplanation)).toEqual([expect.stringContaining("/dev/cli"), expect.stringContaining("someone else's")]);
  });

  // parity: P09-035, P19-177, P22-244
  it("blocks an install beside another copy and lists where the copies are", () => {
    const source = `${NPM}extension-web-access`;
    const conflicts = [conflict(source, { ownerPath: "/b" }), conflict(source, { ownerPath: "/a", removal: { kind: "trash", path: "/a" } }), conflict(source, { ownerPath: "/a" })];
    const missing = find(items({ conflicts }), "web-access");
    expect([statusLabel(missing), missing.canInstall, missing.canRemoveDuplicates]).toEqual(["Duplicate", false, true]);
    expect(statusExplanation(missing)).toBe(t("hub.plugins.duplicate.blocked", "/a\n/b"));
    expect(statusExplanation(find(items({ conflicts, installed: ["extension-web-access"] }), "web-access"))).toBe(t("hub.plugins.duplicate.installed", "/a\n/b"));
    expect(find(items({ conflicts: [conflict(source)] }), "web-access").canRemoveDuplicates).toBe(false);
  });

  // parity: P09-039
  it("does not count what an install takes over as a duplicate, until both are there", () => {
    const taken = { ...find(items(), "clipboard"), replacedSources: [`${NPM}extension-bash-async@1.0.0`], replacedTitle: "Background bash" };
    expect([statusExplanation(taken), statusLabel(taken)]).toEqual([t("hub.plugins.replace.explanation", "Background bash"), "Not installed"]);
    expect(statusLabel({ ...taken, isInstalled: true, blockingOwners: ["/b"] })).toBe("Duplicate");
  });

  // parity: P09-016
  it("has one line at a time: progress, then the error, then the success", () => {
    const all = { progress: "p", error: "e", success: "s" } as PluginItem;
    expect([messageOf(all), messageOf({ ...all, progress: undefined }), messageOf({ ...all, progress: undefined, error: undefined })]).toEqual([{ tone: "neutral", text: "p" }, { tone: "error", text: "e" }, { tone: "success", text: "s" }]);
  });

  // parity: P09-031
  it("keeps the card of a feature that is on, unlike an installed plugin's", () => {
    const cards = recommendedCards(items({ bundled: [row("picky-auto-delivery", { kind: "feature", state: "installed" }), row("picky-handoff", { kind: "extension", state: "installed" })] }), { kind: "extension", query: "" }).map(({ id }) => id);
    expect(cards).toContain("picky-auto-delivery");
    expect(cards).not.toContain("picky-handoff");
  });
});

describe("advice", () => {
  const notice = (part: Given): RecommendationNotice | undefined => notices(state(part).host, items(part)).find(({ isKept }) => !isKept);

  // parity: P09-040
  it("is given only to people who have the plugin, on either tab", () => {
    expect(notice({})).toBeUndefined();
    expect(notice({ installed: ["extension-auto-name"] })?.current.id).toBe("auto-name");
  });

  // parity: P09-042, P09-043
  it("goes from installing the replacement to removing the old one, with one button that says so", () => {
    const step = (part: Given) => { const at = notice(part)!; const action = noticeAction(at)!; return [action, noticeActionTitle(action, at)]; };
    const old = "extension-generative-ui";
    expect(step({ installed: [old] })).toEqual(["install", "Install Excalidraw"]);
    expect(step({ installed: [old], pending: { excalidraw: {} } })).toEqual(["installing", "Installing Excalidraw\u2026"]);
    expect(step({ installed: [old], errors: { excalidraw: "no" } })).toEqual(["retryInstall", "Retry installing Excalidraw"]);
    expect(step({ installed: [old, "skill-excalidraw"] })).toEqual(["remove", "Remove Generative UI\u2026"]);
    expect(step({ installed: [old, "skill-excalidraw"], errors: { "generative-ui": "no" } })).toEqual(["retryRemove", "Retry removing Generative UI\u2026"]);
    expect(step({ installed: [old, "skill-excalidraw"], pending: { "generative-ui": {} } })).toEqual(["busy", "Working\u2026"]);
    const source = `${NPM}skill-excalidraw`;
    const blocked = { installed: [old], conflicts: [conflict(source)] };
    expect(step(blocked)).toEqual(["review", "Check status"]);
    expect(noticeAttention(notice(blocked)!)?.id).toBe("excalidraw");
    expect([noticeHeading(notice({ installed: [old] })!), noticeStep(notice({ installed: [old] })!)]).toEqual(["We recommend Excalidraw over Generative UI", "Install Excalidraw first."]);
    expect(noticeHeading(notice({ installed: [old, "skill-excalidraw"] })!)).toBe("You can now remove Generative UI");
  });

  // parity: P09-044
  it("never lets the old plugin go while the replacement is missing, failed or doubled", () => {
    const source = `${NPM}skill-excalidraw`;
    const both = ["extension-generative-ui", "skill-excalidraw"];
    expect(notice({ installed: both })!.canRemoveCurrent).toBe(true);
    for (const part of [{ installed: both.slice(0, 1) }, { installed: both, errors: { excalidraw: "partly" } }, { installed: both, conflicts: [conflict(source)] }]) expect(notice(part)!.canRemoveCurrent).toBe(false);
    expect(notice({ installed: both })!.canInstallReplacement).toBe(false);
  });

  // parity: P09-045
  it("stays away for a decision that was kept, and comes for a new one", () => {
    expect(notice({ installed: ["extension-bash-async"], kept: ["bash-async-builtin-v1"] })).toBeUndefined();
    expect(notice({ installed: ["extension-bash-async"], kept: ["bash-async-to-enhanced-bash-v1"] })).toBeDefined();
  });
});

describe("updates", () => {
  const external = { id: "package:npm:x", kind: "skill", origin: "package", scope: "user", source: "npm:x", name: "x", version: "0.1.0", path: "/x", enabled: true, skills: ["x"], tools: [], commands: [], events: [], removal: "package" } as PluginResource;
  const outdated = { packages: [`${NPM}extension-clipboard`], versions: { [`${NPM}extension-clipboard`]: "1.0.0" }, updates: { sources: [`${NPM}extension-clipboard`, "npm:x"], latestVersions: { [`${NPM}extension-clipboard`]: "1.1.0" } }, listing: { resources: [external] }, bundled: [row("picky-cli", { state: "outdated" })] };
  const card = (part: Given, more: object = {}) => updatesCard({ items: items(part), updated: [], isFirstCheck: false, ...more });

  // parity: P09-046
  it("says that it looks only while nothing is known yet", () => {
    expect(card({}, { isFirstCheck: true })).toEqual({ phase: "checking" });
    expect(card({})).toBeUndefined();
    expect(card(outdated, { isFirstCheck: true })).toMatchObject({ phase: "ready" });
  });

  // parity: P09-047, P09-048
  it("counts both kinds in one card, packages from outside the catalog too, with the versions", () => {
    const ready = card(outdated) as Extract<ReturnType<typeof updatesCard>, { phase: "ready" }>;
    expect(ready.entries.map(({ item }) => item.id)).toEqual(["picky-cli", "clipboard", "package:npm:x"]);
    expect(kindSummary(ready.entries)).toBe("1 extension \u00b7 2 skills");
    expect(ready.entries.map(versionText)).toEqual(["Newer version included with Picky", "v1.0.0 \u2192 v1.1.0", "v0.1.0"]);
    expect(filterItems(items(outdated), { query: "" }).some(({ externalResource }) => externalResource)).toBe(false);
  });

  // parity: P09-051
  it("keeps updated rows, and says so once all are", () => {
    const done = { ...outdated, updates: { sources: [], latestVersions: {} }, bundled: [], updated: ["clipboard", "package:npm:x"] };
    expect(card(done, { updated: done.updated })).toEqual({ phase: "allUpdated", count: 2 });
    const partly = card({ ...outdated, updates: { sources: ["npm:x"], latestVersions: {} }, bundled: [] }, { updated: ["clipboard"] }) as any;
    expect(partly.entries.map(({ state: { kind } }: any) => kind)).toEqual(["updated", "idle"]);
    expect(kindSummary(partly.entries)).toBe("1 skill");
  });

  // parity: P09-052, P09-054, P10-116
  it("leaves an edited skill to its comparison, and one that cannot be read alone", () => {
    const edited = (fingerprint: string | null) => find(items({ bundled: [row("picky-cli", { state: "outdated", modifiedSkill: { fingerprint } })] }), "picky-cli");
    expect([edited("a"), edited(null)].map(({ allowsBulkUpdate }) => allowsBulkUpdate)).toEqual([false, false]);
    expect(statusExplanation(edited("a"))).toBe(t("hub.skills.reviewAtTop"));
    expect(statusExplanation(edited(null))).toMatch(/^Update paused/);
  });
});
