import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enablePackageExtensions, listPluginResources, PluginResourceError, setPluginResourceEnabled, type PluginResource } from "./plugin-resources.js";

const TOOLS = "npm:@demo/pi-extension-tools";
const PACK = "npm:@demo/pi-skill-pack";

let root: string;
let agentDir: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "picky-plugin-resources-"));
  agentDir = join(root, "agent");
  home = join(root, "home");
  await mkdir(home, { recursive: true });
  await writeFixture("extensions/notify/index.ts", "export default function () {}\n");
  await writeFixture("extensions/solo.ts", "export default function () {}\n");
  await writeFixture("skills/alpha/SKILL.md", "---\nname: alpha\ndescription: Answers alpha questions.\n---\n\nbody\n");
  await writeFixture("npm/node_modules/@demo/pi-extension-tools/index.ts", "export default function () {}\n");
  await writeFixture("npm/node_modules/@demo/pi-extension-tools/package.json", JSON.stringify({
    name: "@demo/pi-extension-tools", version: "1.2.3", description: "Demo tools.", pi: { extensions: ["./index.ts"] },
  }));
  await writeFixture("npm/node_modules/@demo/pi-skill-pack/skills/one/SKILL.md", "---\nname: one\ndescription: First skill.\n---\n");
  await writeFixture("npm/node_modules/@demo/pi-skill-pack/skills/two/SKILL.md", "---\nname: two\ndescription: Second skill.\n---\n");
  await writeFixture("npm/node_modules/@demo/pi-skill-pack/package.json", JSON.stringify({
    name: "@demo/pi-skill-pack", version: "0.4.0", description: "Two demo skills.", pi: { skills: ["./skills"] },
  }));
  await writeFixture("settings.json", JSON.stringify({ packages: [TOOLS, PACK] }, null, 2));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeFixture(relativePath: string, content: string, base = agentDir): Promise<string> {
  const path = join(base, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
  return path;
}

/** Pi also discovers the real `~/.agents/skills`; only this test's directories are asserted. */
async function listed(options: Parameters<typeof listPluginResources>[0] = { agentDir }) {
  const listing = await listPluginResources(options, { homeDir: home });
  const ours = (resources: PluginResource[]) => resources.filter((resource) => resource.path.startsWith(root));
  return { ...listing, resources: ours(listing.resources), folderResources: listing.folder ? ours(listing.folder.resources) : undefined };
}

function find(resources: PluginResource[], kind: PluginResource["kind"], name: string): PluginResource {
  const match = resources.find((resource) => resource.kind === kind && resource.name === name);
  if (!match) throw new Error(`Missing ${kind} ${name}: ${JSON.stringify(resources.map((resource) => resource.name))}`);
  return match;
}

async function settings(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>;
}

describe("listPluginResources", () => {
  // parity: P22-249
  it("lists packages and local folders, offering the Trash only for auto-discovered folders", async () => {
    const { resources, live } = await listed();

    expect(live).toBe(false);
    expect(find(resources, "extension", "notify")).toMatchObject({
      origin: "local", scope: "user", enabled: true, path: join(agentDir, "extensions", "notify"),
      baseDir: join(agentDir, "extensions"), removal: "trash", trashPath: join(agentDir, "extensions", "notify"),
    });
    expect(find(resources, "extension", "solo")).toMatchObject({ path: join(agentDir, "extensions", "solo.ts"), removal: "trash" });
    expect(find(resources, "extension", "@demo/pi-extension-tools")).toMatchObject({
      id: `package:${TOOLS}`, origin: "package", source: TOOLS, version: "1.2.3", description: "Demo tools.",
      path: join(agentDir, "npm", "node_modules", "@demo", "pi-extension-tools"), removal: "package",
    });
    expect(find(resources, "extension", "@demo/pi-extension-tools").trashPath).toBeUndefined();
    expect(find(resources, "skill", "alpha")).toMatchObject({
      origin: "local", description: "Answers alpha questions.", skills: ["alpha"], baseDir: join(agentDir, "skills"), removal: "trash",
    });
    // A package with several skills is one row named after the package.
    expect(find(resources, "skill", "@demo/pi-skill-pack")).toMatchObject({
      id: `package:${PACK}`, skills: ["one", "two"], description: "Two demo skills.", version: "0.4.0",
    });
  });

  // parity: P22-249
  it("lists a project folder's resources separately and never offers to remove them", async () => {
    const folder = join(root, "project");
    await writeFixture(".agents/skills/proj/SKILL.md", "---\nname: proj\ndescription: Project only.\n---\n", folder);
    await writeFixture(".pi/extensions/pext/index.ts", "export default function () {}\n", folder);

    const { resources, folderResources } = await listed({ agentDir, folder });

    expect(resources.some((resource) => resource.scope === "project")).toBe(false);
    expect(find(folderResources ?? [], "skill", "proj")).toMatchObject({ scope: "project", removal: "none" });
    expect(find(folderResources ?? [], "extension", "pext")).toMatchObject({ scope: "project", removal: "none" });
  });

  it("ignores a folder that does not exist", async () => {
    const listing = await listPluginResources({ agentDir, folder: join(root, "missing") }, { homeDir: home });

    expect(listing.folder).toBeUndefined();
  });

  // parity: P22-249
  it("joins a live session's registrations, load errors, and skill collisions by path", async () => {
    const notify = join(agentDir, "extensions", "notify", "index.ts");
    const solo = join(agentDir, "extensions", "solo.ts");
    const alpha = join(agentDir, "skills", "alpha", "SKILL.md");

    const { resources, live } = await listed({
      agentDir,
      loaded: {
        extensions: [{ path: notify, resolvedPath: notify, tools: ["notify_send"], commands: ["notify"], events: ["session_start"] }],
        extensionErrors: [{ path: solo, error: "Cannot find module 'missing-dep'" }],
        skillCollisions: [{ name: "alpha", winnerPath: "/elsewhere/alpha/SKILL.md", loserPath: alpha }],
      },
    });

    expect(live).toBe(true);
    expect(find(resources, "extension", "notify")).toMatchObject({ tools: ["notify_send"], commands: ["notify"], events: ["session_start"] });
    expect(find(resources, "extension", "notify").loadError).toBeUndefined();
    expect(find(resources, "extension", "solo")).toMatchObject({ loadError: "Cannot find module 'missing-dep'", tools: [] });
    expect(find(resources, "skill", "alpha").shadowedBy).toEqual({ name: "alpha", path: "/elsewhere/alpha/SKILL.md" });
  });
});

describe("setPluginResourceEnabled", () => {
  it("turns a local folder off and back on through overrides that Pi resolves", async () => {
    const id = find((await listed()).resources, "extension", "notify").id;

    await setPluginResourceEnabled({ agentDir, kind: "extension", id, enabled: false });

    expect((await settings()).extensions).toEqual(["-extensions/notify/index.ts"]);
    // Still listed while off, so it can be turned back on.
    expect(find((await listed()).resources, "extension", "notify").enabled).toBe(false);

    await setPluginResourceEnabled({ agentDir, kind: "extension", id, enabled: true });

    expect((await settings()).extensions).toEqual(["+extensions/notify/index.ts"]);
    const notifyRows = (await listed()).resources.filter((resource) => resource.kind === "extension" && resource.name === "notify");
    expect(notifyRows).toHaveLength(1);
    expect(notifyRows[0]?.enabled).toBe(true);
  });

  it("switches every entry of a package row and leaves other packages as written", async () => {
    await setPluginResourceEnabled({ agentDir, kind: "skill", id: `package:${PACK}`, enabled: false });

    expect((await settings()).packages).toEqual([
      TOOLS,
      { source: PACK, skills: ["-skills/one/SKILL.md", "-skills/two/SKILL.md"] },
    ]);
    expect(find((await listed()).resources, "skill", "@demo/pi-skill-pack").enabled).toBe(false);

    await setPluginResourceEnabled({ agentDir, kind: "skill", id: `package:${PACK}`, enabled: true });

    expect(find((await listed()).resources, "skill", "@demo/pi-skill-pack").enabled).toBe(true);
    expect(find((await listed()).resources, "extension", "@demo/pi-extension-tools").enabled).toBe(true);
  });

  it.each([
    ["an override", ["-index.ts"]],
    ["an empty filter", []],
  ])("turns a matching package's extensions back on when %s switched them off, leaving other packages alone", async (_label, filter) => {
    const before = await settings();
    await writeFixture("settings.json", JSON.stringify({ ...before, packages: [{ source: TOOLS, extensions: filter }, PACK] }));
    await setPluginResourceEnabled({ agentDir, kind: "skill", id: `package:${PACK}`, enabled: false });

    await expect(enablePackageExtensions({ agentDir, matches: (source) => source === TOOLS })).resolves.toEqual([TOOLS]);

    expect(find((await listed()).resources, "extension", "@demo/pi-extension-tools").enabled).toBe(true);
    expect(find((await listed()).resources, "skill", "@demo/pi-skill-pack").enabled).toBe(false);
    await expect(enablePackageExtensions({ agentDir, matches: (source) => source === TOOLS })).resolves.toEqual([]);
  });

  it("rejects a resource that is no longer installed without touching settings", async () => {
    const before = await settings();

    const change = setPluginResourceEnabled({ agentDir, kind: "extension", id: `local:${join(agentDir, "extensions", "gone", "index.ts")}`, enabled: false });

    await expect(change).rejects.toBeInstanceOf(PluginResourceError);
    await expect(change).rejects.toMatchObject({ code: "notFound" });
    expect(await settings()).toEqual(before);
  });
});
