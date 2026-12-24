/** What the catalog offers and what may be done with it (`PickyHubPluginCatalogTests`, `CuratedPluginInstallerTests`, `PickySkillInstallerTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import copy from "../../../i18n/hub/plugins.json";
import { setLocale, t } from "../../i18n";
import { BUNDLED, CURATED, SUBAGENT_SKILLS } from "./model/catalog";
import { compareSkill, diffLines } from "./model/comparison";
import { projectFolders } from "./model/folders";
import { allowsPlainUpdate, blockingConflicts, canInstall, canRemove, canRemoveDuplicates, dashboardPicks, filterItems, messageOf, metaLine, recommendedCards, recommendedCategories, statusExplanation, statusLabel, type PluginItem } from "./model/item";
import { canInstallReplacement, canRemoveCurrent, noticeAction, noticeActionTitle, noticeAttention, noticeHeading, notices, noticeStep, RECOMMENDATIONS } from "./model/recommendation";
import { installedPackage, isPinnedSource, packageIdentity } from "./model/source";
import { pluginItems, type PluginsState } from "./model/state";
import type { BundledRow, PackageConflict, PluginResource } from "./model/types";
import { kindSummary, updatesCard, versionText } from "./model/updates";
import { addPluginStrings } from "./strings";

beforeEach(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
  addPluginStrings();
});

const root = path.join(process.cwd(), "..");
const swift = (file: string): string => readFileSync(path.join(root, "Picky", file), "utf8");
const NPM = "npm:@ryan_nookpi/pi-";
const state = (part: Partial<PluginsState> & { installed?: string[] } = {}): PluginsState => ({
  catalog: CURATED, mainAgentName: "Picky", files: { packages: (part.installed ?? []).map((name) => NPM + name), manifests: {} }, bundled: [], updates: { sources: [], latestVersions: {} }, isCheckingUpdates: false, hasCheckedUpdates: true, conflicts: {}, listing: { resources: [] },
  isListing: false, hasListed: true, folders: [], pending: {}, leaving: [], busyResources: [], errors: {}, successes: {}, resourceErrors: {}, updated: [], kept: new Set(), kind: "extension", query: "", collapsed: new Set(), ...part,
});
const items = (part?: Parameters<typeof state>[0]): PluginItem[] => pluginItems(state(part));
const find = (list: readonly PluginItem[], id: string): PluginItem => list.find((item) => item.id === id)!;
const conflict = (source: string, part: Partial<PackageConflict> = {}): PackageConflict => ({ source, kind: "tool", name: "x", ownerPath: "/other", ...part });
const row = (name: string, part: Partial<BundledRow> = {}): BundledRow => ({ name, kind: "skill", status: { state: "notInstalled" }, ...part });

describe("the list", () => {
  // parity: P09-001, P09-003, P09-004
  it("is the Swift list: ids, order, sources, commands, setup and metadata", () => {
    const view = swift("Hub/Plugins/CompanionPanelExtensionsView.swift");
    const metadata = swift("Hub/Plugins/PickyHubPluginCatalog.swift");
    const order = [.../curatedDefaults: \[PickyCuratedPlugin\] = \[([\s\S]*?)\n {4}\]/.exec(view)![1]!.matchAll(/^\s*\.(\w+),?$/gm)].map(([, name]) => name!);
    expect(CURATED).toHaveLength(23);
    expect(order).toHaveLength(23);
    for (const [index, name] of order.entries()) {
      const plugin = CURATED[index]!;
      if (name.startsWith("rigorousEngineering")) { expect(plugin).toMatchObject({ id: `rigorous-engineering-${plugin.edition!.language}`, checksDuplicates: true }); continue; }
      const body = new RegExp(`static let ${name} = PickyCuratedPlugin\\(([\\s\\S]*?)\\n {4}\\)`).exec(view)![1]!;
      const text = (field: string): string | undefined => new RegExp(`${field}: "([^"]+)"`).exec(body)?.[1];
      expect({ id: plugin.id, title: plugin.title, description: plugin.description, command: plugin.command, source: plugin.source, setup: plugin.setup, checks: plugin.checksDuplicates === true, isCron: plugin.isRequired === true })
        .toEqual({ id: text("id"), title: text("titleKey"), description: text("descriptionKey"), command: text("commandName"), source: text("source"), setup: text("setupKey"), checks: body.includes("checksDuplicates: true"), isCron: body.includes("kind: .cron") });
      const [, category, provider, icon] = new RegExp(`"${plugin.id}": \\.init\\(\\s*category: \\.(\\w+), provider: "([^"]+)", systemImage: "([^"]+)"`).exec(metadata)!;
      expect({ category: plugin.category, icon: plugin.icon, uses: plugin.useCases.length, provider }).toEqual({ category, icon, uses: 2, provider: "@ryan_nookpi" });
    }
    expect(items().filter(({ kind }) => kind === "skill").map(({ id }) => id)).toEqual(["skill-creator", "excalidraw", "tmux-terminal", "chrome-cdp", "a4", "hairline", "rigorous-engineering-ko", "rigorous-engineering-en"]);
  });

  // parity: P09-002, P10-113
  it("puts what ships with Picky first, one entry each, and leaves out what this build lacks", () => {
    const names = swift("App/PickySkillInstaller.swift");
    for (const skill of ["picky-cli", "picky-device", "picky-chrome", "picky-ui-customise", ...[...names.matchAll(/case \w+ = "(picky-[\w-]+)"/g)].map(([, name]) => name!)]) expect(BUNDLED[skill]?.command, skill).toBe(`/skill:${skill}`);
    for (const skill of SUBAGENT_SKILLS) expect(names).toContain(`"${skill}"`);
    const listed = items({ bundled: [row("picky-auto-delivery", { kind: "feature" }), row("picky-pdf"), row("picky-cli", { status: { state: "bundleMissing" } }), row("picky-handoff", { kind: "extension" })] });
    expect(listed.slice(0, 4).map(({ id, kind }) => [id, kind])).toEqual([["picky-handoff", "extension"], ["picky-pdf", "skill"], ["picky-auto-delivery", "extension"], ["ask-user-question", "extension"]]);
    expect(listed.slice(0, 3).map(metaLine)).toEqual(["Task management \u00b7 Picky", "Content \u00b7 Picky", "Task management \u00b7 Picky"]);
    expect(listed.slice(0, 3).every(({ isInstalled }) => !isInstalled)).toBe(true);
    expect(new Set(Object.values(BUNDLED).map(({ title }) => t(title))).size).toBe(Object.keys(BUNDLED).length);
  });

  // parity: P09-220
  it("has the Mac's copy in both languages, also for keys the builds cannot see", () => {
    const catalog = JSON.parse(readFileSync(path.join(root, "Picky/Resources/Localizable.xcstrings"), "utf8")).strings;
    const { $comment: _, ...entries } = copy as Record<string, any>;
    for (const [key, text] of Object.entries(entries)) for (const locale of ["ko", "en"]) expect(text[locale], key).toBe(catalog[key].localizations[locale].stringUnit.value);
    for (const locale of ["ko", "en"] as const) {
      setLocale(locale);
      for (const plugin of [...CURATED, ...Object.values(BUNDLED)]) for (const key of [plugin.title, plugin.description, ...plugin.useCases, ...(plugin.setup ? [plugin.setup] : []), ...RECOMMENDATIONS.map(({ reason }) => reason)]) expect(t(key), key).not.toBe(key);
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
    const shown = (part: Parameters<typeof state>[0]) => filterItems(items(part), { query: "" }).map(({ id }) => id);
    for (const { plugin } of RECOMMENDATIONS) expect(shown({})).not.toContain(plugin);
    expect(shown({ installed: ["extension-auto-name"] })).toContain("auto-name");
    expect(shown({ pending: { "auto-name": {} } })).toContain("auto-name");
    expect(shown({ errors: { "auto-name": "no" } })).toContain("auto-name");
    expect(canInstall(find(items(), "auto-name"))).toBe(false);
  });

  // parity: P09-007
  it("never offers cron, which cannot be removed either", () => {
    for (const installed of [[], ["extension-cron"]]) expect(filterItems(items({ installed }), { query: "" }).some(({ id }) => id === "cron")).toBe(false);
    expect(canRemove(find(items({ installed: ["extension-cron"] }), "cron"))).toBe(false);
  });

  // parity: P09-008, P09-009
  it("offers one language edition, and stays with the one that is installed", () => {
    const offered = (part?: Parameters<typeof state>[0]) => filterItems(items(part), { query: "" }).map(({ id }) => id).filter((id) => id.startsWith("rigorous"));
    expect(offered()).toEqual(["rigorous-engineering-en"]);
    setLocale("ko");
    expect(offered()).toEqual(["rigorous-engineering-ko"]);
    expect(offered({ installed: ["skill-rigorous-engineering-en"] })).toEqual(["rigorous-engineering-en"]);
    expect(offered({ errors: { "rigorous-engineering-en": "no" } })).toEqual(["rigorous-engineering-en"]);
    expect(canInstall(find(items(), "rigorous-engineering-en"))).toBe(false);
  });

  // parity: P09-010
  it("picks four for the dashboard: the missing ones first, and a used card keeps its place", () => {
    const picks = (part?: Parameters<typeof state>[0]) => dashboardPicks(items(part)).map(({ id }) => id);
    expect(picks()).toEqual(["web-access", "excalidraw", "vcc-ko", "clipboard"]);
    expect(picks({ installed: ["extension-web-access"] })).toEqual(["excalidraw", "vcc-ko", "clipboard", "web-access"]);
    expect(picks({ installed: ["extension-web-access"], successes: { "web-access": "Installed" } })[0]).toBe("web-access");
  });

  // parity: P09-011, P09-049
  it("reads Pi's own files: the identity without the version, a pin, and only the right manifest", () => {
    const files = { packages: [{ source: `${NPM}extension-clipboard@1.2.3` }, `${NPM}extension-cron@^2.0.0`], manifests: { "@ryan_nookpi/pi-extension-clipboard": { name: "@ryan_nookpi/pi-extension-clipboard", version: "1.2.3" }, "@ryan_nookpi/pi-extension-cron": { name: "other", version: "9.9.9" } } };
    expect(packageIdentity("npm:@a/b@1.0.0")).toBe("npm:@a/b");
    expect(["npm:@a/b", "npm:@a/b@^1.0.0", "npm:@a/b@1.0.0"].map(isPinnedSource)).toEqual([false, false, true]);
    expect(installedPackage(`${NPM}extension-clipboard`, files)).toEqual({ source: `${NPM}extension-clipboard@1.2.3`, isPinned: true, version: "1.2.3" });
    expect(installedPackage(`${NPM}extension-cron`, files)).toEqual({ source: `${NPM}extension-cron@^2.0.0`, isPinned: false });
    const outdated = { files, updates: { sources: [`${NPM}extension-clipboard`, `${NPM}extension-cron`], latestVersions: {} } };
    expect([find(items(outdated), "clipboard").hasUpdate, find(items(outdated), "cron").hasUpdate]).toEqual([false, true]);
  });

  // parity: P09-077, P11-268
  it("searches words, category, provider and command, and offers categories that have a card", () => {
    const ids = (query: string) => filterItems(items(), { query }).map(({ id }) => id);
    expect(ids("  SESSION_RECALL ")).toEqual(["vcc-ko"]);
    expect(ids("research")).toContain("web-access");
    expect(ids("@ryan_nookpi").length).toBeGreaterThan(8);
    expect(recommendedCategories(items(), "extension")).toEqual(["development", "research", "taskManagement", "content"]);
    expect(recommendedCategories(items({ installed: ["extension-web-access"] }), "extension")).not.toContain("research");
  });
});

describe("one plugin", () => {
  // parity: P10-114, P09-014
  it("says what state a bundled plugin is in, and never touches a folder that is the user's", () => {
    const bundled = (status: BundledRow["status"]) => find(items({ bundled: [row("picky-cli", { status })] }), "picky-cli");
    const all = (["notInstalled", "installed", "outdated", "legacySymlink"] as const).map((name) => bundled({ state: name }));
    expect(all.map(statusLabel)).toEqual(["Not installed", "Installed", "Update available", t("status.extensions.badge.legacySymlink")]);
    expect(all.map(canInstall)).toEqual([true, false, false, true]);
    expect(all.map(canRemove)).toEqual([false, true, true, false]);
    const own = [bundled({ state: "developerOverride", target: "/dev/cli" }), bundled({ state: "conflict", reason: "someone else's" })];
    expect(own.map((item) => [canInstall(item), canRemove(item)])).toEqual([[false, false], [false, false]]);
    expect(own.map(statusExplanation)).toEqual([expect.stringContaining("/dev/cli"), expect.stringContaining("someone else's")]);
  });

  // parity: P09-035
  it("blocks an install beside another copy and lists where the copies are", () => {
    const source = `${NPM}extension-web-access`;
    const conflicts = { [source]: [conflict(source, { ownerPath: "/b" }), conflict(source, { ownerPath: "/a", removal: { kind: "trash", path: "/a" } }), conflict(source, { ownerPath: "/a" })] };
    const missing = find(items({ conflicts }), "web-access");
    expect([statusLabel(missing), canInstall(missing), canRemoveDuplicates(missing)]).toEqual(["Duplicate", false, true]);
    expect(statusExplanation(missing)).toBe(t("hub.plugins.duplicate.blocked", "/a\n/b"));
    expect(statusExplanation(find(items({ conflicts, installed: ["extension-web-access"] }), "web-access"))).toBe(t("hub.plugins.duplicate.installed", "/a\n/b"));
    expect(canRemoveDuplicates(find(items({ conflicts: { [source]: [conflict(source)] } }), "web-access"))).toBe(false);
  });

  // parity: P09-039
  it("does not count what an install takes over as a duplicate, until both are there", () => {
    const plugin = CURATED.find(({ id }) => id === "enhanced-bash")!;
    const conflicts = { [plugin.source]: [conflict(plugin.source, { removal: { kind: "package", source: `${NPM}extension-bash-async@1.0.0` } })] };
    const item = { ...find(items({ conflicts }), "enhanced-bash"), isRetired: false };
    expect([canInstall(item), blockingConflicts(item).length]).toEqual([true, 0]);
    expect(statusExplanation(item)).toBe(t("hub.plugins.replace.explanation", t("extensions.curated.bashAsync.title")));
    expect(statusLabel({ ...item, isInstalled: true })).toBe("Duplicate");
  });

  // parity: P09-016
  it("has one line at a time: progress, then the error, then the success", () => {
    const all = { progress: "p", error: "e", success: "s" } as PluginItem;
    expect([messageOf(all), messageOf({ ...all, progress: undefined }), messageOf({ ...all, progress: undefined, error: undefined })]).toEqual([{ tone: "neutral", text: "p" }, { tone: "error", text: "e" }, { tone: "success", text: "s" }]);
  });

  // parity: P09-031
  it("keeps the card of a feature that is on, unlike an installed plugin's", () => {
    const cards = recommendedCards(items({ bundled: [row("picky-auto-delivery", { kind: "feature", status: { state: "installed" } }), row("picky-handoff", { kind: "extension", status: { state: "installed" } })] }), { kind: "extension", query: "" }).map(({ id }) => id);
    expect(cards).toContain("picky-auto-delivery");
    expect(cards).not.toContain("picky-handoff");
  });
});

describe("advice", () => {
  const notice = (part: Parameters<typeof state>[0], kept = new Set<string>()) => notices(items(part), kept)[0];

  // parity: P09-040
  it("is given for eight decisions, two with a replacement, only to people who have the plugin", () => {
    const source = swift("Hub/Plugins/PickyPluginRecommendation.swift");
    expect(RECOMMENDATIONS).toHaveLength(8);
    for (const { id, plugin, replacement, reason } of RECOMMENDATIONS) expect(source).toMatch(new RegExp(`id: "${id}",\\s+pluginID: "${plugin}",\\s+${replacement ? `replacementID: "${replacement}",\\s+` : ""}reasonKey: "${reason.replaceAll(".", "\\.")}"`));
    expect(RECOMMENDATIONS.filter(({ replacement }) => replacement).map(({ replacement }) => replacement)).toEqual(["excalidraw", "picky-chrome"]);
    expect(notice({})).toBeUndefined();
    expect(notice({ installed: ["extension-auto-name"], kind: "skill", query: "zzz" })?.current.id).toBe("auto-name");
  });

  // parity: P09-042, P09-043
  it("goes from installing the replacement to removing the old one, with one button that says so", () => {
    const step = (part: Parameters<typeof state>[0]) => { const at = notice(part)!; const action = noticeAction(at)!; return [action, noticeActionTitle(action, at)]; };
    const old = "extension-generative-ui";
    expect(step({ installed: [old] })).toEqual(["install", "Install Excalidraw"]);
    expect(step({ installed: [old], pending: { excalidraw: {} } })).toEqual(["installing", "Installing Excalidraw\u2026"]);
    expect(step({ installed: [old], errors: { excalidraw: "no" } })).toEqual(["retryInstall", "Retry installing Excalidraw"]);
    expect(step({ installed: [old, "skill-excalidraw"] })).toEqual(["remove", "Remove Generative UI\u2026"]);
    expect(step({ installed: [old, "skill-excalidraw"], errors: { "generative-ui": "no" } })).toEqual(["retryRemove", "Retry removing Generative UI\u2026"]);
    expect(step({ installed: [old, "skill-excalidraw"], pending: { "generative-ui": {} } })).toEqual(["busy", "Working\u2026"]);
    const source = `${NPM}skill-excalidraw`;
    const blocked = { installed: [old], conflicts: { [source]: [conflict(source)] } };
    expect(step(blocked)).toEqual(["review", "Check status"]);
    expect(noticeAttention(notice(blocked)!)?.id).toBe("excalidraw");
    expect([noticeHeading(notice({ installed: [old] })!), noticeStep(notice({ installed: [old] })!)]).toEqual(["We recommend Excalidraw over Generative UI", "Install Excalidraw first."]);
    expect(noticeHeading(notice({ installed: [old, "skill-excalidraw"] })!)).toBe("You can now remove Generative UI");
  });

  // parity: P09-044
  it("never lets the old plugin go while the replacement is missing, failed or doubled", () => {
    const source = `${NPM}skill-excalidraw`;
    const both = ["extension-generative-ui", "skill-excalidraw"];
    expect(canRemoveCurrent(notice({ installed: both })!)).toBe(true);
    for (const part of [{ installed: both.slice(0, 1) }, { installed: both, errors: { excalidraw: "partly" } }, { installed: both, conflicts: { [source]: [conflict(source)] } }]) expect(canRemoveCurrent(notice(part)!)).toBe(false);
    expect(canInstallReplacement(notice({ installed: both })!)).toBe(false);
  });

  // parity: P09-045
  it("stays away for a decision that was kept, and comes for a new one", () => {
    expect(notice({ installed: ["extension-bash-async"] }, new Set(["bash-async-builtin-v1"]))).toBeUndefined();
    expect(notice({ installed: ["extension-bash-async"] }, new Set(["bash-async-to-enhanced-bash-v1"]))).toBeDefined();
  });
});

describe("updates", () => {
  const external = { id: "package:npm:x", kind: "skill", origin: "package", scope: "user", source: "npm:x", name: "x", version: "0.1.0", path: "/x", enabled: true, skills: ["x"], tools: [], commands: [], events: [], removal: "package" } as PluginResource;
  const outdated = { files: { packages: [`${NPM}extension-clipboard`], manifests: { "@ryan_nookpi/pi-extension-clipboard": { name: "@ryan_nookpi/pi-extension-clipboard", version: "1.0.0" } } }, updates: { sources: [`${NPM}extension-clipboard`, "npm:x"], latestVersions: { [`${NPM}extension-clipboard`]: "1.1.0" } }, listing: { resources: [external] }, bundled: [row("picky-cli", { status: { state: "outdated" } })] };
  const card = (part: Parameters<typeof state>[0], more: object = {}) => updatesCard({ items: items(part), updated: [], isFirstCheck: false, ...more });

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
    const edited = (fingerprint: string | null) => find(items({ bundled: [row("picky-cli", { status: { state: "outdated" }, modifiedSkill: { fingerprint } })] }), "picky-cli");
    expect([edited("a"), edited(null)].map(allowsPlainUpdate)).toEqual([false, false]);
    expect(statusExplanation(edited("a"))).toBe(t("hub.skills.reviewAtTop"));
    expect(statusExplanation(edited(null))).toMatch(/^Update paused/);
  });
});

describe("the comparison of a skill", () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  const files = (entries: Record<string, string | Uint8Array>) => new Map(Object.entries(entries).map(([name, data]) => [name, typeof data === "string" ? bytes(data) : data]));
  const marks = (old: string, next: string) => diffLines(bytes(old), bytes(next))?.map(({ mark, text }) => ({ removed: "-", added: "+", same: " ", gap: "~" })[mark] + text);

  // parity: P09-055
  it("shows changed lines with two around them, and a mark for what is left out", () => {
    const old = Array.from({ length: 12 }, (_, index) => `l${index}`).join("\n");
    expect(marks(old, old.replace("l6", "new"))).toEqual(["~", " l4", " l5", "-l6", "+new", " l7", " l8", "~"]);
    expect(marks("a\nb\nc", "a\nc")).toEqual([" a", "-b", " c"]);
    expect(marks("a", "a\nb")).toEqual([" a", "+b"]);
    const { changes, canOpen } = compareSkill(files({ "SKILL.md": "a", same: "x", gone: "y" }), files({ "SKILL.md": "b", same: "x", added: "z" }));
    expect([changes.map(({ path: name }) => name), canOpen]).toEqual([["SKILL.md", "added", "gone"], true]);
    expect(compareSkill(files({}), files({ "SKILL.md": "b" })).canOpen).toBe(false);
  });

  // parity: P09-056
  it("names a file it cannot show and never calls it unchanged", () => {
    const next = files({ binary: new Uint8Array([1, 0, 2]), text: new Uint8Array([0xff, 0xfe]), large: "x".repeat(256 * 1024 + 1), long: "x\n".repeat(4_000), empty: "" });
    expect(compareSkill(files({ long: "y\n" }), next).changes).toEqual([{ path: "binary" }, { path: "empty", lines: expect.anything() }, { path: "large" }, { path: "long" }, { path: "text" }]);
  });
});

// parity: P09-087, P11-274
it("offers project folders that add something of their own: default, pinned, recent, eight at most", () => {
  const there = new Set(["/h/a", "/h/a/.pi/skills", "/h/repo/sub", "/h/repo/.agents/skills", "/h/plain", "/h/plain/.git", "/h/.agents/skills", "/h/stops/sub", "/h/stops/.git", "/h/.pi", "/h/none"]);
  const probe = { home: "/h", exists: (file: string) => there.has(file) || /^\/h\/n\d+(\/\.pi\/settings\.json)?$/.test(file) };
  expect(projectFolders("~/a", ["/h/repo/sub/", "/h/plain"], ["/h/a", "/h/stops/sub", "/h/none", "/h/gone"], probe)).toEqual(["/h/a", "/h/repo/sub"]);
  expect(projectFolders("", [], Array.from({ length: 12 }, (_, index) => `/h/n${index}`), probe)).toHaveLength(8);
});
