/** `PickySkillInstallerTests` and `PickyExtensionInstallerTests`, case by case, and what differs on Windows. */
import { existsSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BundledPlugins, type BundledPlugin, type BundledPluginsOptions } from "./bundled-plugins.js";
import { compareSkillFiles } from "./skill-comparison.js";

const CLI: BundledPlugin = { name: "picky-cli", kind: "skill" };
const HANDOFF: BundledPlugin = { name: "picky-handoff", kind: "extension" };

let root: string;
let plugins: BundledPlugins;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-bundled-plugins-"));
  plugins = make();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const make = (part: Partial<BundledPluginsOptions> = {}): BundledPlugins => new BundledPlugins({ resourcesDir: path.join(root, "Resources"), agentDir: path.join(root, "agent"), buildLabel: "1.0", ...part });
const main = ({ kind }: BundledPlugin): string => (kind === "skill" ? "SKILL.md" : "index.ts");
const source = ({ name, kind }: BundledPlugin): string => path.join(root, "Resources", kind === "skill" ? "pi-skills" : "pi-extensions", name);
const target = ({ name, kind }: BundledPlugin): string => path.join(root, "agent", kind === "skill" ? "skills" : "extensions", name);
const metadata = (plugin: BundledPlugin): string => path.join(target(plugin), `.picky-${plugin.kind}-install.json`);
async function bundle(plugin: BundledPlugin, text = "# Stub\n"): Promise<void> {
  await mkdir(source(plugin), { recursive: true });
  await writeFile(path.join(source(plugin), main(plugin)), text);
}
async function own(plugin: BundledPlugin, text = "mine"): Promise<void> {
  await mkdir(target(plugin), { recursive: true });
  await writeFile(path.join(target(plugin), main(plugin)), text);
}
/** A junction needs no privilege on Windows; elsewhere the kind is ignored. */
async function link(plugin: BundledPlugin, destination: string): Promise<void> {
  await mkdir(path.dirname(target(plugin)), { recursive: true });
  await symlink(destination, target(plugin), "junction");
}
const installedText = (plugin: BundledPlugin): Promise<string> => readFile(path.join(target(plugin), main(plugin)), "utf8");
const stateOf = async (plugin: BundledPlugin): Promise<string> => (await plugins.read(plugin)).state;
/** Nothing Picky made on the way is left beside the installs. */
const leftovers = async (plugin: BundledPlugin): Promise<string[]> => (await readdir(path.dirname(target(plugin)))).filter((name) => name.startsWith("."));

describe.each([CLI, HANDOFF])("$name", (plugin) => {
  // parity: P10-114, P19-181
  it("is missing from a build that does not carry it, else not installed", async () => {
    expect(await stateOf(plugin)).toBe("bundleMissing");
    await expect(plugins.install(plugin)).rejects.toMatchObject({ code: "bundledPluginMissing" });
    expect(existsSync(target(plugin))).toBe(false);
    await bundle(plugin);
    expect(await stateOf(plugin)).toBe("notInstalled");
    await expect(plugins.remove(plugin)).rejects.toMatchObject({ code: "bundledPluginNotInstalled" });
  });

  // parity: P09-030, P19-182, P19-186
  it("is copied into the Pi folder with a file that marks it as Picky's, and removed again", async () => {
    await bundle(plugin);
    await mkdir(path.join(source(plugin), "deep"));
    await writeFile(path.join(source(plugin), "deep", "more.txt"), "more");
    await plugins.install(plugin);
    expect(await stateOf(plugin)).toBe("installed");
    expect(await installedText(plugin)).toBe("# Stub\n");
    expect(await readFile(path.join(target(plugin), "deep", "more.txt"), "utf8")).toBe("more");
    expect(JSON.parse(await readFile(metadata(plugin), "utf8"))).toEqual({ managedBy: "picky", appBuildLabel: "1.0", fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), installedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) });
    const written = (await stat(metadata(plugin))).mtimeMs;
    await plugins.install(plugin);
    expect((await stat(metadata(plugin))).mtimeMs).toBe(written);

    await plugins.remove(plugin);
    expect(await stateOf(plugin)).toBe("notInstalled");
    expect(await leftovers(plugin)).toEqual([]);
  });

  // parity: P19-181, P19-182
  it("is outdated once the build carries another text, and installing again updates it", async () => {
    await bundle(plugin);
    await plugins.install(plugin);
    await bundle(plugin, "new");
    expect(await plugins.read(plugin)).toEqual({ ...plugin, state: "outdated" });
    await plugins.install(plugin, { updateOnly: true });
    expect([await stateOf(plugin), await installedText(plugin)]).toEqual(["installed", "new"]);
    expect(await leftovers(plugin)).toEqual([]);
  });

  // parity: P10-114, P19-181, P19-186
  it("never touches a folder that is the user's", async () => {
    await bundle(plugin);
    await own(plugin);
    expect(await plugins.read(plugin)).toEqual({ ...plugin, state: "conflict", reason: `Custom directory at ${target(plugin)}.` });
    await expect(plugins.install(plugin)).rejects.toMatchObject({ code: "bundledPluginConflict" });
    await expect(plugins.remove(plugin)).rejects.toMatchObject({ code: "bundledPluginNotManaged", message: `Refusing to remove '${plugin.name}': Custom directory at ${target(plugin)}.` });
    expect(await installedText(plugin)).toBe("mine");
  });

  // parity: P19-181, P19-186
  it("leaves a developer's link alone, and replaces an old link into the app", async () => {
    await bundle(plugin);
    const developer = path.join(root, "dev-tree");
    await mkdir(developer);
    await link(plugin, developer);
    const status = await plugins.read(plugin);
    expect(status.state).toBe("developerOverride");
    expect(path.resolve(status.target!)).toBe(developer);
    await expect(plugins.install(plugin)).rejects.toMatchObject({ code: "bundledPluginConflict" });
    await expect(plugins.remove(plugin)).rejects.toMatchObject({ code: "bundledPluginNotManaged", message: expect.stringContaining(`Refusing to remove '${plugin.name}': Symlink points to ${status.target}`) });
    expect(path.resolve(await readlink(target(plugin)))).toBe(developer);

    await rm(developer, { recursive: true });
    expect((await plugins.read(plugin)).state).toBe("conflict");
    await rm(target(plugin), { recursive: true });

    await link(plugin, source(plugin));
    expect(await stateOf(plugin)).toBe("legacySymlink");
    await plugins.install(plugin);
    expect((await lstat(target(plugin))).isDirectory()).toBe(true);
    expect(await stateOf(plugin)).toBe("installed");
    await plugins.remove(plugin);
    await link(plugin, source(plugin));
    await plugins.remove(plugin);
    expect(existsSync(target(plugin))).toBe(false);
    // The link went, not what it points at.
    expect(existsSync(path.join(source(plugin), main(plugin)))).toBe(true);
  });

  // parity: P19-182
  it("keeps the old copy when the new one cannot take its place", async () => {
    await bundle(plugin);
    await plugins.install(plugin);
    await bundle(plugin, "new");
    const held = make({ rename: (from, to) => (from.includes(".installing-") ? Promise.reject(Object.assign(new Error("in use"), { code: "EPERM" })) : rename(from, to)) });
    await expect(held.install(plugin)).rejects.toMatchObject({ code: "bundledPluginFailed", message: expect.stringContaining("in use") });
    expect([await stateOf(plugin), await installedText(plugin)]).toEqual(["outdated", "# Stub\n"]);
    expect(await leftovers(plugin)).toEqual([]);
    const locked = make({ rename: () => Promise.reject(Object.assign(new Error("in use"), { code: "EPERM" })) });
    await expect(locked.remove(plugin)).rejects.toMatchObject({ code: "bundledPluginFailed" });
    expect(await installedText(plugin)).toBe("# Stub\n");
  });
});

describe("a skill the user edited", () => {
  const edit = async (text: string): Promise<void> => writeFile(path.join(target(CLI), "SKILL.md"), text);
  beforeEach(async () => {
    await bundle(CLI);
    await plugins.install(CLI);
    await edit("mine");
    await bundle(CLI, "new");
  });

  // parity: P09-052, P09-053, P10-116, P19-183
  it("is replaced only as the text that was reviewed", async () => {
    const { modifiedSkill } = await plugins.read(CLI);
    const reviewed = modifiedSkill!.fingerprint!;
    await expect(plugins.install(CLI, { updateOnly: true })).rejects.toMatchObject({ code: "bundledPluginChanged" });
    const { installed, bundled } = await plugins.files(CLI);
    expect((await compareSkillFiles(installed!, bundled!)).changes).toEqual([{ path: "SKILL.md", lines: [{ mark: "removed", text: "mine" }, { mark: "added", text: "new" }] }]);
    await edit("later edit");
    await expect(plugins.install(CLI, { updateOnly: true, reviewed })).rejects.toMatchObject({ code: "bundledPluginChanged", message: expect.stringContaining("The skill changed. Review it before updating.") });
    expect(await installedText(CLI)).toBe("later edit");
    await plugins.install(CLI, { updateOnly: true, reviewed: (await plugins.read(CLI)).modifiedSkill!.fingerprint! });
    expect([await stateOf(CLI), await installedText(CLI)]).toEqual(["installed", "new"]);
    expect((await plugins.read(CLI)).modifiedSkill).toBeUndefined();
  });

  // parity: P09-054, P19-187
  it("is never replaced while it cannot be verified", async () => {
    await edit("# Stub\n");
    await symlink(root, path.join(target(CLI), "local-link"), "junction");
    expect((await plugins.read(CLI)).modifiedSkill).toEqual({ fingerprint: null });
    for (const options of [{}, { updateOnly: true }, { updateOnly: true, reviewed: "f00d" }]) await expect(plugins.install(CLI, options)).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect((await plugins.files(CLI)).installed).toBeUndefined();
    expect(await installedText(CLI)).toBe("# Stub\n");
  });

  // parity: P19-187
  it("is not read, and so never replaced, when it is larger than 16 MB", async () => {
    await edit("# Stub\n");
    const large = path.join(target(CLI), "video.bin");
    await writeFile(large, Buffer.alloc(16 * 1024 * 1024));
    expect((await plugins.read(CLI)).modifiedSkill).toEqual({ fingerprint: null });
    await expect(plugins.install(CLI, { updateOnly: true })).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect(await installedText(CLI)).toBe("# Stub\n");
    await rm(large);
    await plugins.install(CLI, { updateOnly: true });
    expect(await installedText(CLI)).toBe("new");
  });

  // parity: P19-187
  // Windows has no such bit; a file nobody may read there needs another account.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is never replaced while a file in it cannot be read", async () => {
    await edit("# Stub\n");
    const secret = path.join(target(CLI), "notes.txt");
    await writeFile(secret, "x");
    await chmod(secret, 0);
    expect((await plugins.read(CLI)).modifiedSkill).toEqual({ fingerprint: null });
    await expect(plugins.install(CLI, { updateOnly: true })).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect(await installedText(CLI)).toBe("# Stub\n");
  });

  it("is not brought back by an update once the user removed it or put another folder there", async () => {
    await rm(target(CLI), { recursive: true });
    await expect(plugins.install(CLI, { updateOnly: true })).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect(existsSync(target(CLI))).toBe(false);
    await own(CLI);
    await expect(plugins.install(CLI, { updateOnly: true })).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect(await installedText(CLI)).toBe("mine");
  });

  // parity: P19-183
  it("is left alone when it changes while the new copy is being made", async () => {
    await edit("# Stub\n");
    // The clock is read for the metadata, after the first look at the skill and before the last one.
    const racing = make({ now: () => { writeFileSync(path.join(target(CLI), "SKILL.md"), "typed just now"); return new Date(); } });
    await expect(racing.install(CLI)).rejects.toMatchObject({ code: "bundledPluginChanged" });
    expect(await installedText(CLI)).toBe("typed just now");
    expect(await leftovers(CLI)).toEqual([]);
  });
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-188
it("an extension's update does not look for the user's edits", async () => {
  await bundle(HANDOFF);
  await plugins.install(HANDOFF);
  await writeFile(path.join(target(HANDOFF), "index.ts"), "mine");
  await writeFile(path.join(target(HANDOFF), "extra.ts"), "mine too");
  await bundle(HANDOFF, "new");
  expect((await plugins.read(HANDOFF)).modifiedSkill).toBeUndefined();
  await plugins.install(HANDOFF, { updateOnly: true });
  expect(await installedText(HANDOFF)).toBe("new");
  expect(existsSync(path.join(target(HANDOFF), "extra.ts"))).toBe(false);
});

describe("skills Picky looks after itself", () => {
  const skill = (name: string): BundledPlugin => ({ name, kind: "skill" });
  const SKILLS = ["self-healing", "stress-interview", "dynamic-workflow"].map(skill);

  // parity: P19-185
  it("installs what is missing, updates what nobody edited, and leaves the user's own folder and edits", async () => {
    const skipped: string[] = [];
    const ensure = (): Promise<string[]> => plugins.ensure(SKILLS, (name) => skipped.push(name));
    // This build lacks the last one.
    for (const plugin of SKILLS.slice(0, 2)) await bundle(plugin);
    await own(SKILLS[1]!);
    expect(await ensure()).toEqual(["self-healing"]);
    expect(await ensure()).toEqual([]);
    await bundle(SKILLS[0]!, "new");
    expect(await ensure()).toEqual(["self-healing"]);
    expect([await installedText(SKILLS[0]!), await installedText(SKILLS[1]!)]).toEqual(["new", "mine"]);
    await writeFile(path.join(target(SKILLS[0]!), "SKILL.md"), "edited");
    await bundle(SKILLS[0]!, "newer");
    expect(await ensure()).toEqual([]);
    expect(skipped).toEqual(["self-healing"]);
    expect(await installedText(SKILLS[0]!)).toBe("edited");
    expect(existsSync(target(SKILLS[2]!))).toBe(false);
  });

  // parity: P19-184
  it("updates installed skills but not edited ones, ignores what Finder adds, and says when one has to be tried again", async () => {
    const names = ["picky-cli", "picky-device", "picky-chrome"].map(skill);
    for (const plugin of names) {
      await bundle(plugin);
      if (plugin.name !== "picky-chrome") await plugins.install(plugin);
      await bundle(plugin, "new");
    }
    await writeFile(path.join(target(names[1]!), "custom.txt"), "local");
    await writeFile(path.join(target(names[0]!), ".DS_Store"), "finder");
    await writeFile(path.join(target(names[0]!), "._SKILL.md"), Buffer.from([0, 5, 22, 7]));
    expect(await plugins.updateUnedited(names, () => undefined)).toEqual({ names: ["picky-cli"], isComplete: true });
    expect(existsSync(target(names[2]!))).toBe(false);

    await bundle(names[0]!, "next");
    const blocked = path.join(target(names[0]!), "local-link");
    await symlink(root, blocked, "junction");
    expect(await plugins.updateUnedited(names, () => undefined)).toEqual({ names: [], isComplete: false });
    await rm(blocked, { recursive: true });
    expect(await plugins.updateUnedited(names, () => undefined)).toEqual({ names: ["picky-cli"], isComplete: true });
  });
});
