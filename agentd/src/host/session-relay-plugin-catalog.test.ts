/** The plugin catalog as a client meets it: through the Host's session endpoint, with real files. */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, registrationCommand, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PluginCatalogResultEventSchema, PluginCatalogSnapshotEventSchema, type PluginCatalogResult, type PluginState } from "./plugin-catalog-protocol.js";
import { PluginCatalogService } from "./plugin-catalog-service.js";
import { PluginCatalogStore } from "./plugin-catalog-store.js";
import { createHostPluginCatalog, bundledResourcesDir } from "./plugin-catalog-wiring.js";
import { BundledPlugins } from "./plugins/bundled-plugins.js";
import { PLUGIN_CATALOG } from "./plugins/catalog-data.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";
type Client = { client: FakeClient; ask(type: string, fields?: object): Promise<Record<string, unknown>> };

let root: string;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let service: PluginCatalogService;
let trashed: string[];
let coreSettings: Record<string, unknown> | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-plugin-catalog-"));
  for (const name of ["picky-cli", "self-healing", "stress-interview"]) await bundle(name, "# Stub\n");
  await mkdir(agent(), { recursive: true });
  [trashed, coreSettings] = [[], { "pickleAgent.autoRoute": true }];
  await start();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const agent = (...parts: string[]): string => path.join(root, "agent", ...parts);
async function bundle(name: string, text: string): Promise<void> {
  const folder = path.join(root, "resources", "pi-skills", name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "SKILL.md"), text);
}
/** A Host that starts, or starts again, on the same folders. */
async function start(): Promise<void> {
  const store = new PluginCatalogStore(root);
  await store.ready;
  service = new PluginCatalogService({
    store, agentDir: agent(), bundled: new BundledPlugins({ resourcesDir: path.join(root, "resources"), agentDir: agent(), buildLabel: "1" }),
    readCoreSettings: async () => coreSettings, readFolders: () => ({ pinned: [path.join(root, "pinned")], recent: [path.join(root, "recent")] }), home: path.join(root, "home"),
    moveToTrash: async (file) => { trashed.push(file); },
  });
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  const topology = new FakeTopology();
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), pluginCatalog: service, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}

let nextId = 0;
async function connect(capabilities: string[] = ["pluginCatalog"]): Promise<Client> {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (frame: object): void => connection.receive(JSON.stringify(frame));
  send({ ...registrationCommand("R"), capabilities: ["sessionProjectionV2", ...capabilities] });
  await network.quiesce();
  return {
    client,
    /** The frame that ends the command: its result, its ack, or its error. */
    async ask(type, fields = {}) {
      const id = `cmd-${(nextId += 1)}`;
      send({ id, protocolVersion: PROTOCOL, type, ...fields });
      return vi.waitFor(() => {
        const answer = client.frames.find((frame) => frame.commandId === id && ["ack", "error", "pluginCatalogResult"].includes(frame.type as string));
        if (!answer) throw new Error(`${type} was not answered`);
        return answer;
      }, 5_000);
    },
  };
}
async function result<Kind extends PluginCatalogResult["kind"]>(kind: Kind, answer: Promise<Record<string, unknown>>): Promise<Extract<PluginCatalogResult, { kind: Kind }>> {
  const { result: value } = PluginCatalogResultEventSchema.parse(await answer);
  expect(value.kind).toBe(kind);
  return value as Extract<PluginCatalogResult, { kind: Kind }>;
}
const states = async ({ ask }: Client, fields: object = {}): Promise<Map<string, PluginState>> => new Map((await result("states", ask("readPluginStates", { language: "en", ...fields }))).states.plugins.map((state) => [state.id, state]));
const snapshots = ({ client }: Client) => client.framesOfType("pluginCatalogSnapshot").map((frame) => PluginCatalogSnapshotEventSchema.parse(frame));

describe("a client of the plugin catalog", () => {
  it("is given what the pages keep, and no daemon hears of any of it", async () => {
    const page = await connect();
    expect(snapshots(page)).toMatchObject([{ revision: 0, seeded: false, keptRecommendations: [] }]);
    expect(snapshots(page)[0]).not.toHaveProperty("connectors");
    expect((await result("catalog", page.ask("getPluginCatalog"))).catalog.plugins).toHaveLength(35);
    expect((await result("gmailSetup", page.ask("getGmailSetup", { language: "ko-KR" }))).setup.instruction).toContain("Reply language: Korean.");
    expect(primary.current.frames).toMatchObject([{ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] }]);
  });

  it("is only one that registered: another one is refused and is sent nothing", async () => {
    const other = await connect([]);
    expect(await other.ask("getPluginCatalog")).toMatchObject({ type: "error", code: "pluginCatalogNotRegistered" });
    const page = await connect();
    await page.ask("keepPluginRecommendation", { recommendationId: "auto-name-builtin-v1" });
    await page.ask("installBundledPlugin", { name: "picky-cli" });
    expect(other.client.frames.filter((frame) => (frame.type as string).startsWith("plugin"))).toEqual([]);
  });

  it("reads what is installed from Pi's files, the bundled folders, and the core settings", async () => {
    await writeFile(agent("settings.json"), JSON.stringify({ packages: ["npm:@ryan_nookpi/pi-extension-clipboard@^1.0.0"] }));
    const page = await connect();
    const read = await states(page, { updates: ["npm:@ryan_nookpi/pi-extension-clipboard"] });
    expect(read.get("clipboard")).toMatchObject({ isInstalled: true, installedSource: "npm:@ryan_nookpi/pi-extension-clipboard@^1.0.0", hasUpdate: true });
    expect(read.get("picky-cli")).toMatchObject({ isInstalled: false, canInstall: true, bundled: { state: "notInstalled" } });
    expect(read.get("picky-auto-delivery")).toMatchObject({ isInstalled: true, canRemove: true });
    // Not in this build, and a setting nobody could read.
    coreSettings = undefined;
    const again = await states(page);
    expect([again.has("picky-pdf"), again.has("picky-auto-delivery")]).toEqual([false, false]);
  });

  // parity: P09-030, P10-115
  it("installs and removes what ships with Picky, and the other clients hear that files changed", async () => {
    const [page, other] = [await connect(), await connect()];
    expect((await result("bundled", page.ask("installBundledPlugin", { name: "picky-cli" }))).bundled).toEqual({ name: "picky-cli", kind: "skill", state: "installed" });
    expect(await readFile(agent("skills", "picky-cli", "SKILL.md"), "utf8")).toBe("# Stub\n");
    expect((await result("bundled", page.ask("removeBundledPlugin", { name: "picky-cli" }))).bundled.state).toBe("notInstalled");
    expect(existsSync(agent("skills", "picky-cli"))).toBe(false);
    expect(other.client.framesOfType("pluginFilesChanged").map(({ names }) => names)).toEqual([["picky-cli"], ["picky-cli"]]);
    expect(page.client.framesOfType("pluginFilesChanged")).toEqual([]);
    expect(await page.ask("removeBundledPlugin", { name: "picky-cli" })).toMatchObject({ type: "error", code: "bundledPluginNotInstalled" });
    for (const name of ["../../etc", "clipboard", "picky-auto-delivery"]) expect(await page.ask("installBundledPlugin", { name })).toMatchObject({ type: "error", code: "bundledPluginUnknown" });
  });

  // parity: P09-053
  it("compares an edited skill and replaces exactly the text it was shown", async () => {
    const page = await connect();
    await page.ask("installBundledPlugin", { name: "picky-cli" });
    await writeFile(agent("skills", "picky-cli", "SKILL.md"), "mine");
    await bundle("picky-cli", "new");
    const shown = await result("comparison", page.ask("compareBundledSkill", { name: "picky-cli" }));
    expect(shown.comparison).toEqual({ canOpen: true, changes: [{ path: "SKILL.md", lines: [{ mark: "removed", text: "mine" }, { mark: "added", text: "new" }] }] });
    expect((await states(page)).get("picky-cli")).toMatchObject({ hasUpdate: true, allowsBulkUpdate: false, bundled: { modifiedSkill: { fingerprint: shown.fingerprint } } });
    await writeFile(agent("skills", "picky-cli", "SKILL.md"), "later");
    expect(await page.ask("installBundledPlugin", { name: "picky-cli", updateOnly: true, reviewed: shown.fingerprint })).toMatchObject({ type: "error", code: "bundledPluginChanged" });
    const { fingerprint } = await result("comparison", page.ask("compareBundledSkill", { name: "picky-cli" }));
    expect((await result("bundled", page.ask("installBundledPlugin", { name: "picky-cli", updateOnly: true, reviewed: fingerprint }))).bundled.state).toBe("installed");
    expect(await readFile(agent("skills", "picky-cli", "SKILL.md"), "utf8")).toBe("new");
  });

  // parity: P09-038, P19-178
  it("moves only a resource to the Trash", async () => {
    const page = await connect();
    await mkdir(agent("skills", "own"), { recursive: true });
    expect(await page.ask("trashPluginResource", { path: agent("skills", "own") })).toMatchObject({ type: "ack" });
    expect(await page.ask("trashPluginResource", { path: agent("skills") })).toMatchObject({ code: "pluginTrashRefused" });
    expect(await page.ask("trashPluginResource", { path: agent("skills", "gone") })).toMatchObject({ code: "pluginTrashMissing" });
    expect(trashed).toEqual([agent("skills", "own")]);
  });

  it("lists the folders of the Host's own list that add Pi resources, after the default one", async () => {
    for (const name of ["pinned", "home/start"]) await mkdir(path.join(root, ...name.split("/"), ".pi", "skills"), { recursive: true });
    await mkdir(path.join(root, "recent"));
    const page = await connect();
    expect((await result("projectFolders", page.ask("listPluginProjectFolders", { defaultFolder: "~/start" }))).folders).toEqual([path.join(root, "home", "start"), path.join(root, "pinned")]);
  });
});

describe("what the pages keep", () => {
  // parity: P09-045
  it("is the advice the user turned down, for every client and after a restart, and an app's own list joins it once", async () => {
    await writeFile(agent("settings.json"), JSON.stringify({ packages: ["npm:@ryan_nookpi/pi-extension-auto-name", "npm:@ryan_nookpi/pi-extension-bash-async"] }));
    const [page, other] = [await connect(), await connect()];
    expect(await page.ask("keepPluginRecommendation", { recommendationId: "made-up" })).toMatchObject({ code: "pluginRecommendationUnknown" });
    await page.ask("keepPluginRecommendation", { recommendationId: "auto-name-builtin-v1" });
    // A decision of an older build about Bash Async does not hide the new one.
    await page.ask("seedKeptPluginRecommendations", { recommendationIds: ["bash-async-to-enhanced-bash-v1"] });
    await page.ask("seedKeptPluginRecommendations", { recommendationIds: ["memory-layer-builtin-v1"] });
    const kept = { seeded: true, keptRecommendations: ["auto-name-builtin-v1", "bash-async-to-enhanced-bash-v1"] };
    expect(snapshots(other).at(-1)).toMatchObject(kept);
    await start();
    const later = await connect();
    expect(snapshots(later)).toMatchObject([kept]);
    const { advice } = (await result("states", later.ask("readPluginStates", { language: "en" }))).states;
    expect(advice.map(({ id, isKept }) => [id, isKept])).toEqual([["bash-async-builtin-v1", false], ["auto-name-builtin-v1", true]]);
  });

  // parity: P09-088
  it("is the last list of services, for the next page before the daemon answers; one that cannot be read costs nothing else", async () => {
    const connectors = [{ id: "gmail", state: "connected", account: "a@example.com", clientConfigured: true }];
    const page = await connect();
    await page.ask("rememberConnectors", { connectors });
    await page.ask("keepPluginRecommendation", { recommendationId: "auto-name-builtin-v1" });
    await start();
    expect(snapshots(await connect())[0]).toMatchObject({ connectors, keptRecommendations: ["auto-name-builtin-v1"] });
    await writeFile(path.join(root, "Host", "connector-status.json"), JSON.stringify({ version: 1, revision: 1, seeded: false, connectors: [{ id: "gmail", state: "unheard of" }] }));
    await start();
    const [snapshot] = snapshots(await connect());
    expect(snapshot).not.toHaveProperty("connectors");
    expect(snapshot!.keptRecommendations).toEqual(["auto-name-builtin-v1"]);
  });
});

describe("skills the Host looks after when it starts", () => {
  const text = (name: string): Promise<string> => readFile(agent("skills", name, "SKILL.md"), "utf8");

  // parity: P10-118, P21-013, P19-184, P19-185
  it("installs missing subagent skills, updates unedited skills once per build, and tells the first client", async () => {
    const page = await connect();
    await page.ask("installBundledPlugin", { name: "picky-cli" });
    await mkdir(agent("skills", "stress-interview"), { recursive: true });
    await writeFile(agent("skills", "stress-interview", "SKILL.md"), "my own");
    await start();
    await bundle("picky-cli", "two");
    await service.maintainSkills("2");
    expect([await text("picky-cli"), await text("self-healing"), await text("stress-interview")]).toEqual(["two", "# Stub\n", "my own"]);
    expect((await connect()).client.framesOfType("pluginFilesChanged")).toMatchObject([{ names: ["self-healing", "picky-cli"] }]);
    expect((await connect()).client.framesOfType("pluginFilesChanged")).toEqual([]);

    // The same build does not look again, also after a restart; the next one does, but not over an edit.
    await bundle("picky-cli", "three");
    await start();
    await service.maintainSkills("2");
    expect(await text("picky-cli")).toBe("two");
    await service.maintainSkills("3");
    expect(await text("picky-cli")).toBe("three");
    await writeFile(agent("skills", "picky-cli", "SKILL.md"), "edited");
    await bundle("picky-cli", "four");
    await service.maintainSkills("4");
    expect(await text("picky-cli")).toBe("edited");
  });

  // parity: P19-184
  it("tries a skill that could not be updated again at the next start of the same build", async () => {
    const page = await connect();
    await page.ask("installBundledPlugin", { name: "picky-cli" });
    await bundle("picky-cli", "two");
    const blocked = agent("skills", "picky-cli", "local-link");
    await symlink(root, blocked, "junction");
    await start();
    await service.maintainSkills("2");
    expect(await text("picky-cli")).toBe("# Stub\n");
    await rm(blocked, { recursive: true });
    await start();
    await service.maintainSkills("2");
    expect(await text("picky-cli")).toBe("two");
  });

  it("does so only when no Mac app does it, for the Pi folder the Host was given", async () => {
    const create = (maintainsSkills: boolean) => createHostPluginCatalog({ env: { PI_CODING_AGENT_DIR: agent() }, appSupportDir: root, build: "9", maintainsSkills, resourcesDir: path.join(root, "resources"), readCoreSettings: async () => undefined, readFolders: () => ({ pinned: [], recent: [] }) });
    /** Changes run one at a time, so this one ends after whatever the start began. */
    const settle = async ({ service: started, ready }: ReturnType<typeof create>): Promise<void> => {
      await ready;
      await started.handle({ sendPluginCatalogSnapshot() {}, sendPluginCatalogResult() {}, sendPluginFilesChanged() {}, ackPluginCatalogCommand() {}, failPluginCatalogCommand() {} }, { id: "x", protocolVersion: PROTOCOL, type: "keepPluginRecommendation", recommendationId: "auto-name-builtin-v1" });
    };
    await settle(create(false));
    expect(existsSync(agent("skills"))).toBe(false);
    await settle(create(true));
    expect(await text("self-healing")).toBe("# Stub\n");
  });

  // parity: P19-179, P19-185
  it("finds the skills this repository, and so every package, puts beside agentd", () => {
    const offered = (kind: string) => PLUGIN_CATALOG.plugins.filter(({ bundled }) => bundled === kind).map(({ id }) => id);
    expect(offered("skill").sort()).toEqual([
      "picky-chrome", "picky-cli", "picky-device", "picky-documents", "picky-pdf", "picky-presentations", "picky-spreadsheets", "picky-template-creator", "picky-ui-customise", "picky-visualize",
    ]);
    expect(offered("extension")).toEqual(["picky-handoff"]);
    // Those Picky looks after itself have no card.
    expect(PLUGIN_CATALOG.subagentSkills).toEqual(["self-healing", "stress-interview", "dynamic-workflow"]);
    expect(PLUGIN_CATALOG.plugins.filter(({ id }) => PLUGIN_CATALOG.subagentSkills.includes(id))).toEqual([]);
    for (const name of [...offered("skill"), ...PLUGIN_CATALOG.subagentSkills]) expect(existsSync(path.join(bundledResourcesDir(), "pi-skills", name, "SKILL.md")), name).toBe(true);
    expect(existsSync(path.join(bundledResourcesDir(), "pi-extensions", "picky-handoff"))).toBe(true);
  });
});
