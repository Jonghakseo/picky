/** The Host's plugin rules against what the Mac app's Swift answers (`contracts/plugin-catalog`, recorded by scripts/plugin-catalog-fixture/run.sh). */
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PluginCatalogSchema, type BundledPluginState, type PackageConflict, type PluginActivity, type PluginState } from "../plugin-catalog-protocol.js";
import { PLUGIN_CATALOG } from "./catalog-data.js";
import { decidePlugins } from "./decisions.js";
import { gmailSetup } from "./gmail-setup.js";
import { readInstalledPackages } from "./installed-packages.js";
import { packageIdentity } from "./package-source.js";
import { readFingerprint, readPluginFiles, type PluginFile } from "./plugin-files.js";
import { hasProjectResources, projectFolders } from "./project-folders.js";
import { isResourceEntry } from "./resource-trash.js";
import { compareSkillFiles } from "./skill-comparison.js";

const recorded = <Case>(name: string): Case[] => JSON.parse(readFileSync(path.join(process.cwd(), "..", "contracts", "plugin-catalog", name), "utf8")) as Case[];

let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(tmpdir(), "picky-plugin-answers-")); });
afterAll(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

type RecordedFile = { text: string } | { base64: string } | { repeat: string; count: number; end?: string } | { link: string };
const contentOf = (file: Exclude<RecordedFile, { link: string }>): Buffer =>
  "text" in file ? Buffer.from(file.text) : "base64" in file ? Buffer.from(file.base64, "base64") : Buffer.from(file.repeat.repeat(file.count) + (file.end ?? ""));
async function makeTree(folder: string, tree: Record<string, RecordedFile>): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  for (const [name, file] of Object.entries(tree)) {
    // The recorder's file names were written by Foundation, which takes characters apart.
    const target = path.join(folder, name.normalize("NFD"));
    await mkdir(path.dirname(target), { recursive: true });
    // Windows lets everyone make a junction, and only some users a symbolic link; both are links to the reader.
    if ("link" in file) await symlink(path.join(folder, file.link), target, "junction");
    else await writeFile(target, contentOf(file));
  }
}
async function makePaths(folder: string, paths: readonly string[]): Promise<void> {
  for (const name of paths) {
    const target = path.join(folder, name);
    await mkdir(name.endsWith("/") ? target : path.dirname(target), { recursive: true });
    if (!name.endsWith("/")) await writeFile(target, "");
  }
}

describe("the catalog", () => {
  // parity: P09-001, P09-002, P09-003, P09-004, P09-040, P10-113
  it("is the Mac's: plugins in order, categories, advice, the dashboard's pool, and the subagent skills", () => {
    const [mac] = recorded<Record<string, unknown>>("catalog.json");
    // Only the Host's list names the setting behind a feature.
    const plugins = PLUGIN_CATALOG.plugins.map(({ setting: _, ...plugin }) => plugin);
    expect({ ...PLUGIN_CATALOG, plugins }).toEqual(mac);
    expect(PLUGIN_CATALOG.plugins.filter(({ setting }) => setting).map(({ id, setting }) => [id, setting])).toEqual([["picky-auto-delivery", "pickleAgent.autoRoute"]]);
    expect(PluginCatalogSchema.parse(PLUGIN_CATALOG)).toEqual(PLUGIN_CATALOG);
  });
});

interface Decision {
  input: { language: string; packages: { id: string; isPinned: boolean }[]; bundled: BundledPluginState[]; updates: string[]; conflicts: PackageConflict[]; kept: string[]; activity: PluginActivity };
  answer: Record<"listed" | "installed" | "visible" | "canInstall" | "canRemove" | "hasUpdate" | "bulk" | "canRemoveDuplicates" | "unoffered" | "dashboard", string[]> & Record<"replaced" | "blocking", Record<string, string[]>> & { advice: unknown[] };
}

describe("what may be done with each plugin", () => {
  // parity: P09-006, P09-007, P09-008, P09-009, P09-010, P09-023, P09-035, P09-039, P09-044, P09-049, P09-052, P10-114
  it("is what the Mac decides, whatever is installed, busy, failed, duplicated, retired, or kept", () => {
    const cases = recorded<Decision>("decisions.json");
    expect(cases).toHaveLength(80);
    for (const [index, { input, answer }] of cases.entries()) {
      const packages = Object.fromEntries(input.packages.map(({ id, isPinned }) => [id, { source: id, isPinned }]));
      const { plugins, dashboard, advice } = decidePlugins(PLUGIN_CATALOG, { ...input, packages });
      const named = (test: (state: PluginState) => boolean): string[] => plugins.filter(test).map(({ id }) => id);
      const listed = (values: (state: PluginState) => string[]): Record<string, string[]> => Object.fromEntries(plugins.filter((state) => values(state).length > 0).map((state) => [state.id, values(state)]));
      expect({
        listed: named(() => true), installed: named((state) => state.isInstalled), visible: named((state) => state.isVisible), canInstall: named((state) => state.canInstall), canRemove: named((state) => state.canRemove),
        hasUpdate: named((state) => state.hasUpdate), bulk: named((state) => state.allowsBulkUpdate), canRemoveDuplicates: named((state) => state.canRemoveDuplicates), unoffered: named((state) => state.isUnofferedEdition),
        replaced: listed((state) => state.replacedSources), blocking: listed((state) => state.blockingOwners), dashboard, advice,
      }, `case ${index}`).toEqual(answer);
    }
  });
});

describe("Pi's own files", () => {
  // parity: P09-011, P19-172, P19-173
  it("say what is installed, pinned, and in which version, as the Mac reads them", async () => {
    const cases = recorded<{ source: string; packages?: unknown; settings?: string; manifest?: unknown; identity: string; answer: { isInstalled: boolean; isPinned: boolean; version?: string } }>("packages.json");
    for (const [index, { source, packages, settings, manifest, identity, answer }] of cases.entries()) {
      const agentDir = path.join(root, `agent-${index}`);
      const folder = path.join(agentDir, "npm", "node_modules", "@scope", "pack");
      await mkdir(folder, { recursive: true });
      if (settings !== undefined || packages !== undefined) await writeFile(path.join(agentDir, "settings.json"), settings ?? JSON.stringify({ packages }));
      if (manifest !== undefined) await writeFile(path.join(folder, "package.json"), JSON.stringify(manifest));
      const { plugin } = await readInstalledPackages(agentDir, [{ id: "plugin", source }]);
      const label = `case ${index}: ${JSON.stringify(packages ?? settings)}`;
      expect({ isInstalled: plugin !== undefined, isPinned: plugin?.isPinned ?? false, ...(plugin?.version === undefined ? {} : { version: plugin.version }) }, label).toEqual(answer);
      expect(packageIdentity(source), label).toBe(identity);
    }
  });
});

describe("skill folders", () => {
  it("have the fingerprints the Mac writes into its installs", async () => {
    for (const [index, { files, skill, extension }] of recorded<{ files: Record<string, RecordedFile>; skill: string | null; extension: string }>("fingerprints.json").entries()) {
      const folder = path.join(root, `tree-${index}`);
      await makeTree(folder, files);
      const label = `case ${index}: ${Object.keys(files).join(", ")}`;
      expect((await readFingerprint(folder, "skill")) ?? null, label).toBe(skill);
      expect(await readFingerprint(folder, "extension"), label).toBe(extension);
    }
  });

  // parity: P09-055, P09-056
  it("are compared line by line as on the Mac, and a file that cannot be shown is still named", async () => {
    const cases = recorded<{ installed: Record<string, RecordedFile>; bundled: Record<string, RecordedFile>; answer: { canOpen: boolean; changes: { path: string; lines?: [string, string][] }[] } | null }>("comparisons.json");
    expect(cases.length).toBeGreaterThan(150);
    /** From the disk only where a link decides: hundreds of folders take a Windows machine longer than the test may. */
    const filesOf = async (tree: Record<string, RecordedFile>): Promise<PluginFile[] | undefined> => {
      const files = Object.entries(tree).flatMap(([name, file]) => ("link" in file ? [] : [{ path: name, data: contentOf(file) }]));
      if (files.length === Object.keys(tree).length) return files;
      const folder = path.join(root, "compared");
      await makeTree(folder, tree);
      return readPluginFiles(folder, "skill");
    };
    for (const [index, { installed, bundled, answer }] of cases.entries()) {
      const [before, after] = [await filesOf(installed), await filesOf(bundled)];
      const comparison = before && after ? await compareSkillFiles(before, after) : null;
      expect(comparison && { ...comparison, changes: comparison.changes.map(({ path: name, lines }) => ({ path: name, ...(lines ? { lines: lines.map(({ mark, text }) => [mark, text]) } : {}) })) }, `case ${index}`).toEqual(answer);
    }
  });

  it("are compared to the end when every line of a long pair differs", async () => {
    const file = (word: string) => [{ path: "SKILL.md", data: Buffer.from(Array.from({ length: 2_000 }, (_, line) => `${word} ${line}`).join("\n")) }];
    const { changes } = await compareSkillFiles(file("old"), file("new"));
    expect(["removed", "added", "same", "gap"].map((mark) => changes[0]!.lines!.filter((line) => line.mark === mark).length)).toEqual([2_000, 2_000, 0, 0]);
  });
});

describe("project folders", () => {
  // parity: P09-087
  it("are offered as on the Mac: those that add Pi resources, in order, each once, eight at most", async () => {
    const [first, ...cases] = recorded<{ tree?: string[]; probe?: string; default?: string; pinned?: string[]; recent?: string[]; answer: boolean | string[] }>("folders.json");
    const folder = path.join(root, "folders");
    await makePaths(folder, first!.tree!);
    const home = path.join(folder, "home");
    const inside = (name: string): string => (name === "" ? "" : `${folder}${path.sep}${name}`);
    for (const { probe, default: start, pinned, recent, answer } of cases) {
      if (probe !== undefined) expect(await hasProjectResources(inside(probe), home), probe).toBe(answer);
      else expect((await projectFolders([start!, ...pinned!, ...recent!].map(inside), home)).map((found) => path.relative(folder, found).replaceAll(path.sep, "/"))).toEqual(answer);
    }
  });
});

describe("the check before something goes to the Trash", () => {
  // parity: P09-038, P19-178
  it("takes an entry directly inside a folder of Pi resources and nothing else", () => {
    const [, ...cases] = recorded<{ path: string; answer: "accepted" | "refused" | "missing" }>("trash.json");
    for (const { path: file, answer } of cases) expect(isResourceEntry(`/Users/example/.pi/agent/${file}`, "darwin"), file).toBe(answer !== "refused");
    const windows = ["C:\\Users\\a\\.pi\\agent\\skills\\a4", "C:\\Users\\a\\.pi\\agent\\Skills\\a4\\", "c:/Users/a/.pi/agent/extensions/one.ts", "\\\\server\\share\\skills\\a4"];
    for (const file of windows) expect(isResourceEntry(file, "win32"), file).toBe(true);
    for (const file of ["C:\\Users\\a\\skills", "C:\\Users\\a\\skills\\EXTENSIONS", "C:\\Users\\a\\skills\\..\\skills\\a4", "C:\\skills", "C:skills\\a4", "skills\\a4", "C:\\Users\\a\\notes\\a4", "C:\\a\\skills\\a4:stream"]) expect(isResourceEntry(file, "win32"), file).toBe(false);
  });
});

describe("the Gmail setup", () => {
  it("has the Mac's pages and its instruction, with the language of the replies", () => {
    for (const { language, instruction, pages } of recorded<{ language: string; instruction: string; pages: string[] }>("gmail-setup.json")) {
      expect(gmailSetup(language).instruction, language).toBe(instruction);
      expect(gmailSetup(language).pages.map(({ url }) => url)).toEqual(pages);
    }
  });
});
