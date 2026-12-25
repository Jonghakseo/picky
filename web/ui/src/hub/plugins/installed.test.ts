/** The installed list and the rows' states (`PickyHubInstalledResourcesTests`). */
import { beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { canToggle, displayName, firstProblem, folderGroups, installedGroups, isRequired, isRowOn, problemCount, resourceRow, resourceSummary, type InstalledInput } from "./model/installed";
import type { PluginItem } from "./model/item";
import { rowCommands, rowStatus, secondLine, type RowContext } from "./model/row-status";
import type { SubagentsState } from "./model/subagents";
import type { PluginResource } from "./model/types";
import { packageRemovalText } from "./PluginsPage";
import { abbreviated, parentOf } from "./shared/text";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const AGENT = "/h/.pi/agent";
const resource = (part: Partial<PluginResource> & { name: string }): PluginResource => ({ id: part.name, kind: "extension", origin: "local", scope: "user", source: "auto", path: `${AGENT}/extensions/${part.name}`, baseDir: `${AGENT}/extensions`, enabled: true, skills: [], tools: [], commands: [], events: [], removal: "trash", trashPath: `${AGENT}/extensions/${part.name}`, ...part });
const pack = (name: string, part: Partial<PluginResource> = {}): PluginResource => resource({ name, packageName: name, origin: "package", source: `npm:${name}`, baseDir: undefined, removal: "package", trashPath: undefined, ...part });
const CURATED = PLUGIN_CATALOG.plugins.filter(({ bundled }) => !bundled);
const item = (id: string, part: Partial<PluginItem> = {}): PluginItem => {
  const plugin = (PLUGIN_CATALOG.plugins.find((other) => other.id === id) ?? { ...CURATED[0]!, id }) as PluginItem["plugin"];
  const hasUpdate = part.hasUpdate === true;
  return { id, plugin, kind: "extension", title: id, summary: "", isInstalled: true, installedSource: plugin.source, hasUpdate, allowsBulkUpdate: hasUpdate, canInstall: false, canRemove: !plugin.isRequired, canRemoveDuplicates: false, isVisible: true, replacedSources: [], blockingOwners: [], isBusy: false, conflicts: [], ...part };
};
const groups = (part: Partial<InstalledInput>) => installedGroups({ kind: "extension", resources: [], items: [], agentDir: AGENT, query: "", subagentSkills: PLUGIN_CATALOG.subagentSkills, ...part });
const names = (list: ReturnType<typeof installedGroups>) => list.map(({ id, rows }) => [id, rows.map(({ title }) => title)]);
const subagents: SubagentsState = { enabled: true, roles: [], deletedBuiltins: [] };
const context = (part: Partial<RowContext> = {}): RowContext => ({ items: [], resources: [], updateSources: [], busyResources: [], resourceErrors: {}, subagents: { isOn: true, isToggling: false }, home: "/h", ...part });

describe("the groups", () => {
  // parity: P09-059, P09-060, P09-066
  it("go from the catalog over packages to folders, the agent's own first, in the file manager's order", () => {
    const clipboard = CURATED.find(({ id }) => id === "clipboard")!;
    const list = groups({
      items: [item("clipboard", { installedSource: `${clipboard.source}@1.0.0` }), item("picky-handoff", { bundled: { name: "picky-handoff", kind: "extension", state: "developerOverride", target: "/dev" }, isInstalled: false })], subagents,
      resources: [
        pack("@ryan_nookpi/pi-extension-clipboard", { source: `${clipboard.source}@1.0.0` }), pack("@acme/tool"), resource({ name: "v10" }), resource({ name: "v9" }), resource({ name: "picky-handoff" }), resource({ name: "far", path: "/a/extensions/far", baseDir: "/a/extensions" }), resource({ name: "only-here", scope: "project" }),
      ],
    });
    expect(names(list)).toEqual([["catalog", ["clipboard", "Subagents"]], ["packages", ["tool"]], [`folder:${AGENT}/extensions`, ["v9", "v10"]], ["folder:/a/extensions", ["far"]]]);
    expect(groups({}).length).toBe(0);
  });

  // parity: P09-067
  it("keep the subagents' skills together, the user's own copy included", () => {
    const skill = (name: string, baseDir = `${AGENT}/skills`) => resource({ name, kind: "skill", path: `${baseDir}/${name}`, baseDir, skills: [name] });
    const list = groups({ kind: "skill", resources: [skill("self-healing"), skill("dynamic-workflow", "/h/.agents/skills"), skill("mine")], subagents });
    expect(names(list)).toEqual([["subagent-skills", ["dynamic-workflow", "self-healing"]], [`folder:${AGENT}/skills`, ["mine"]]]);
    const [first] = list[0]!.rows;
    expect([canToggle(first!), rowCommands(first!, rowStatus(first!, context()))]).toEqual([true, ["detail", "reveal"]]);
  });

  // parity: P09-061
  it("shorten a package's name", () => {
    expect([pack("@acme/pi-extension-open-pr"), pack("pi-skill-"), pack("@acme/pi-skill-pack", { kind: "skill", name: "brief", skills: ["brief"] }), pack("@acme/pi-skill-pack", { kind: "skill", skills: ["a", "b"] }), resource({ name: "@odd/name" })].map(displayName)).toEqual(["open-pr", "pi-skill-", "brief", "pack", "@odd/name"]);
  });

  // parity: P09-062
  it("describe a row by what it registered when it has no words of its own", () => {
    expect([resource({ name: "a", description: "Words", tools: ["x"] }), resource({ name: "a", commands: ["a", "b", "c", "d"], tools: ["x"] }), resource({ name: "a", tools: ["x"] }), resource({ name: "a", events: ["e"] }), resource({ name: "a" })].map(resourceSummary)).toEqual(["Words", "Commands: /a, /b, /c \u2026", "Tools: x", "Events: e", undefined]);
  });

  // parity: P09-077
  it("are searched by command, path, tool and catalog id, and leave out what is empty", () => {
    const resources = [resource({ name: "one", commands: ["ship-it"] }), pack("@acme/two", { tools: ["fetch_page"] })];
    const search = (query: string) => names(groups({ resources, items: [item("vcc-ko", { title: "Compaction" })], query }));
    expect(search("SHIP-IT")).toEqual([[`folder:${AGENT}/extensions`, ["one"]]]);
    expect(search("fetch_page")).toEqual([["packages", ["two"]]]);
    expect(search("vcc-ko")).toEqual([["catalog", ["Compaction"]]]);
    expect(search("nothing")).toEqual([]);
  });

  // parity: P09-086
  it("name a project folder's places by the path inside it, for reading only", () => {
    const list = folderGroups("skill", { path: "/w/shop", resources: [resource({ name: "deploy", kind: "skill", scope: "project", path: "/w/shop/.agents/skills/deploy", baseDir: "/w/shop/.agents/skills" }), resource({ name: "up", kind: "skill", scope: "project", path: "/h/repo/.agents/skills/up", baseDir: "/h/repo/.agents/skills" })] }, "", "/h");
    expect(list.map(({ path }) => path)).toEqual(["~/repo/.agents/skills", ".agents/skills"]);
    expect(canToggle(list[0]!.rows[0]!)).toBe(false);
  });
});

describe("a row", () => {
  const local = (part: Partial<PluginResource>) => resourceRow(resource({ name: "x", ...part }), "local");
  const catalog = (part: Partial<PluginItem>, id = "clipboard", linked = pack("clip")) => ({ id, origin: { kind: "catalog" as const, item: item(id, part) }, resource: linked, title: id, icon: "link" as const });
  const label = (row: Parameters<typeof rowStatus>[0], part?: Partial<RowContext>) => rowStatus(row, context(part)).label?.text;

  // parity: P09-063
  it("says its state in words", () => {
    expect([
      label(local({ loadError: "boom" })), label(local({ shadowedBy: { name: "x", path: "/y" } })), label(local({ enabled: false, loadError: "boom" })), label(resourceRow(pack("p"), "package"), { updateSources: ["npm:p"] }),
      label(catalog({ bundled: { name: "picky-cli", kind: "skill", state: "legacySymlink" } })), label(local({})),
    ]).toEqual(["Failed to load", "Not used", "Off", "Update available", t("status.extensions.badge.legacySymlink"), undefined]);
  });

  // parity: P09-062
  it("puts a load error before what is used instead, and that before its words", () => {
    const line = (part: Partial<PluginResource>, more?: Partial<RowContext>) => { const row = local({ description: "Words", ...part }); return secondLine(row, rowStatus(row, context(more))); };
    expect(line({ loadError: "boom", shadowedBy: { name: "x", path: "/y" } })).toEqual({ kind: "error", text: "boom" });
    expect(line({ shadowedBy: { name: "x", path: "/h/skills/x/SKILL.md" } })).toEqual({ kind: "shadow", text: "Used instead: ~/skills/x/SKILL.md" });
    expect(line({ shadowedBy: { name: "x", path: "/clip/SKILL.md" } }, { items: [item("clipboard", { title: "Clipboard" })], resources: [pack("c", { path: "/clip", source: CURATED.find(({ id }) => id === "clipboard")!.source })] })?.text).toBe("Used instead: Recommended by Picky \u00b7 Clipboard");
    expect(line({ enabled: false, loadError: "boom" })).toEqual({ kind: "summary", text: "Words" });
  });

  // parity: P09-065
  it("of cron has neither a switch nor a removal", () => {
    const cron = catalog({}, "cron");
    expect([isRequired(cron), canToggle(cron)]).toEqual([true, false]);
    expect(rowCommands(cron, rowStatus(cron, context()))).toEqual(["detail", "cronJobs", "cronSetup", "reveal"]);
  });

  // parity: P09-071, P22-250
  it("offers in its menu what fits it", () => {
    const commands = (row: Parameters<typeof rowStatus>[0], part?: Partial<RowContext>) => rowCommands(row, rowStatus(row, context(part)));
    expect(commands(catalog({ hasUpdate: true, canRemoveDuplicates: true }, "clipboard", pack("clip", { loadError: "boom" })))).toEqual(["detail", "update", "duplicates", "reload", "reveal", "remove"]);
    expect(commands(resourceRow(pack("p"), "package"), { updateSources: ["npm:p"] })).toEqual(["detail", "update", "reveal", "remove"]);
    expect(commands(local({ loadError: "boom" }))).toEqual(["detail", "reload", "reveal", "trash"]);
    expect(commands({ id: "subagents", origin: { kind: "subagents", isOn: true }, title: "", icon: "link" })).toEqual([]);
  });

  // parity: P09-068
  it("of a subagent skill cannot be used while subagents are off, whatever its own switch says", () => {
    const row = resourceRow(resource({ name: "self-healing", kind: "skill" }), "subagentSkill");
    expect([isRowOn(row), rowStatus(row, context({ subagents: { isOn: false, isToggling: false } })).isUnavailable, rowStatus(row, context()).isUnavailable]).toEqual([true, true, false]);
  });

  // parity: P09-079, P11-270
  it("counts as a problem only while it is on and the user's own", () => {
    const resources = [resource({ name: "a", loadError: "x" }), resource({ name: "b", loadError: "x", enabled: false }), resource({ name: "c", loadError: "x", scope: "project" }), resource({ name: "d", kind: "skill", shadowedBy: { name: "d", path: "/d" } })];
    expect([problemCount("extension", resources), problemCount("skill", resources)]).toEqual([1, 1]);
    expect(firstProblem(groups({ resources: [resource({ name: "fine" }), ...resources] }))).toEqual({ group: `folder:${AGENT}/extensions`, row: "a" });
  });
});

// parity: P11-272
it("says what else goes with a package", () => {
  const [both, skills] = [pack("p"), pack("p", { kind: "skill", skills: ["a", "b"] })];
  expect(packageRemovalText(both, [both, skills])).toContain("npm:p\nIts 2 skills are removed too.");
  expect(packageRemovalText(skills, [both, skills])).toContain(t("hub.plugins.installed.remove.alsoExtensions"));
  expect(packageRemovalText(both, [both, pack("other", { kind: "skill" })])).toBe(t("hub.plugins.installed.remove.message", "npm:p"));
});

// parity: P09-070
it("shortens the home folder, with either separator, and only that one", () => {
  expect([abbreviated("/h/x", "/h"), abbreviated("/home/x", "/h"), abbreviated("C:\\Users\\me\\.pi", "C:\\Users\\me"), abbreviated("/h", "/h")]).toEqual(["~/x", "/home/x", "~\\.pi", "~"]);
  expect([parentOf("/a/b/"), parentOf("C:\\a\\b")]).toEqual(["/a", "C:\\a"]);
});
