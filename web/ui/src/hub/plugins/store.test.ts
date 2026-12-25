/** Changes and their results (`PickyHubPluginCatalogTests`, `PickyPluginReloadControllerTests`, `PickyHubSubagentsTests`). */
import { signal } from "@preact/signals";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { packageFailureText } from "./model/failure";
import { reloadProblem, type ReloadState } from "./model/reload";
import { createPlugins } from "./model/store";
import { createPluginHost } from "../../../tools/hub-harness/plugin-host";
import { canSubmit, roleProblem, type SubagentsState } from "./model/subagents";
import type { PackageResult, PluginResource, PluginsPort } from "./model/types";
import { notices } from "./model/recommendation";
import { isShownBy } from "./PluginsPage";
import { DONE } from "./shared/result";

beforeEach(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const flush = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
const NPM = "npm:@ryan_nookpi/pi-extension-";
const failed: PackageResult = { ok: false, failure: { kind: "rejected", detail: "npm ERR!" } };
const refused = { kind: "rejected", detail: "x" } as const;

/** A Host whose package commands wait until the test answers them. */
function world({ installed = [] as string[], updates = [] as string[], catalog = PLUGIN_CATALOG } = {}) {
  const sent: string[] = [];
  const answers = new Map<string, (result: PackageResult) => void>();
  const host = createPluginHost({ packages: installed.map((name) => NPM + name) }, catalog);
  const port = {
    host: host.host, refresh: vi.fn(async (): Promise<any> => DONE), setActivity: vi.fn((activity) => host.change({ activity })), ensureSubagentSkills: vi.fn(async () => false),
    runPackage: (operation: string, source: string) => { sent.push(`${operation} ${source.replace(NPM, "")}`); return new Promise<PackageResult>((resolve) => answers.set(source.replace(NPM, ""), resolve)); },
    checkUpdates: vi.fn(async (): Promise<any> => { host.change({ updates: { sources: updates.map((name) => NPM + name), latestVersions: {} } }); return DONE; }), inspectConflicts: vi.fn(async (): Promise<any> => DONE),
    installBundled: vi.fn(async (): Promise<any> => DONE), removeBundled: vi.fn(async () => DONE), setFeature: vi.fn(async () => DONE), compareSkill: async () => undefined, openSkill: async () => true,
    listResources: vi.fn(async (): Promise<any> => ({ ok: true, value: { resources: [] } })), setResourceEnabled: vi.fn(async (): Promise<any> => DONE), isFolder: async () => true, moveToTrash: vi.fn(async (): Promise<any> => DONE), projectFolders: async () => [],
    open: () => undefined, reveal: () => undefined, keepRecommendation: vi.fn((id: string) => host.change({ kept: [id] })), subagents: { load: vi.fn(() => new Promise(() => undefined)), setEnabled: vi.fn() } as any,
  } satisfies PluginsPort;
  const reload = signal<ReloadState>({ hasPendingChanges: false, isReloading: false, error: null, finished: 0 });
  const clock = { now: 0 };
  const model = createPlugins(port, { state: reload, reload: () => undefined }, { now: () => clock.now });
  /** As client-core does it: what changed on the disk is known before the answer. */
  const answer = async (name: string, result: PackageResult = DONE, next?: string[]): Promise<void> => {
    if (next) host.change({ packages: next.map((other) => NPM + other) });
    const { updates: known } = host.disk();
    if (known && result.ok) host.change({ updates: { ...known, sources: known.sources.filter((source) => source !== NPM + name) } });
    answers.get(name)!(result);
    await flush();
  };
  return { port, host, model, reload, sent, answer, clock, item: (id: string) => model.item(id)! };
}
const opened = async (options?: Parameters<typeof world>[0]) => { const made = world(options); void made.model.refresh(); await flush(); return made; };

describe("one plugin's change", () => {
  // parity: P09-024, P09-025, P09-027, P11-271, P19-175
  it("is busy until its answer and then says how it went, without npm's words", async () => {
    const { model, sent, answer, item } = await opened();
    void model.install("clipboard");
    void model.install("clipboard");
    expect([sent, item("clipboard").isBusy]).toEqual([["install clipboard"], true]);
    await answer("clipboard", DONE, ["clipboard"]);
    expect(item("clipboard")).toMatchObject({ isBusy: false, isInstalled: true, success: "Installed Clipboard." });
    void model.remove("clipboard");
    expect(item("clipboard").success).toBeUndefined();
    await answer("clipboard", failed);
    expect(item("clipboard").error).toBe(t("hub.plugins.error.failed.remove"));
    expect(model.state.value.feedback).toMatchObject({ isError: true, plugin: "clipboard" });
  });

  // parity: P09-027, P19-175
  it("words each failure by its cause", () => {
    const text = (failure: any, changed?: boolean) => packageFailureText("install", { ok: false, failure, changed });
    const texts = [text({ ...refused, code: "duplicate" }), text({ ...refused, code: "held" }), text({ ...refused, code: "timeout" }), text({ kind: "disconnected" }), text(refused, true), text(refused)];
    expect(texts).toEqual(["hub.plugins.error.duplicate", "hub.plugins.error.held", "hub.plugins.error.timeout", "hub.plugins.error.disconnected", "hub.plugins.error.partial", "hub.plugins.error.failed.install"].map((key) => t(key)));
    expect(text({ kind: "timedOut" })).toBe(t("hub.plugins.error.timeout"));
    const plain = (["install", "remove", "update", "setup"] as const).map((operation) => packageFailureText(operation, { ok: false, failure: { ...refused, detail: "npm ERR! code E404" } } as never));
    expect(plain).toEqual(["install", "remove", "update", "setup"].map((operation) => t(`hub.plugins.error.failed.${operation}`)));
    expect([new Set(plain).size, plain.join().includes("npm ERR")]).toEqual([4, false]);
  });

  // parity: P09-026
  it("keeps its result when another one ends differently", async () => {
    const { model, answer, item } = await opened();
    void model.install("clipboard");
    void model.install("cross-agent");
    await answer("clipboard", failed);
    await answer("cross-agent", DONE, ["cross-agent"]);
    expect([item("clipboard").error, item("cross-agent").success]).toEqual([t("hub.plugins.error.failed.install"), expect.stringMatching(/^Installed/)]);
  });

  // parity: P09-032
  it("shows what a half failed one left behind", async () => {
    const { model, answer, item } = await opened();
    void model.install("clipboard");
    await answer("clipboard", failed);
    model.retry();
    await answer("clipboard", { ...failed, changed: true } as PackageResult, ["clipboard"]);
    expect([item("clipboard").isInstalled, item("clipboard").error]).toEqual([true, t("hub.plugins.error.partial")]);
  });

  // parity: P09-029
  it("is repeated by Try again, and told on the page only when no card says it", async () => {
    const { model, sent, answer, item } = await opened();
    void model.install("clipboard");
    void model.install("cross-agent");
    await answer("clipboard", failed);
    expect(isShownBy(model.state.value.feedback!, [item("cross-agent")])).toBe(false);
    expect(isShownBy(model.state.value.feedback!, [item("clipboard")])).toBe(true);
    expect(model.canRetry()).toBe(true);
    model.retry();
    expect(sent.at(-1)).toBe("install clipboard");
  });

  // parity: P09-034
  it("shows the set-up of background scheduling as progress", async () => {
    const { model, answer, item } = await opened({ installed: ["cron"] });
    void model.setUp("cron");
    expect(item("cron").progress).toBe("Setting up background scheduling\u2026");
    await answer("cron");
    expect([item("cron").progress, item("cron").success]).toEqual([undefined, "Cron background scheduling setup verified."]);
  });

  // parity: P09-031, P10-117
  it("of a feature only sets a setting", async () => {
    const { model, port, host, item } = world();
    host.change({ bundled: [{ name: "picky-auto-delivery", kind: "feature", state: "notInstalled" }] });
    void model.refresh();
    await flush();
    await model.install("picky-auto-delivery");
    expect([port.setFeature.mock.calls, port.installBundled.mock.calls.length, item("picky-auto-delivery").success]).toEqual([[["pickleAgent.autoRoute", true]], 0, "Installed Auto delivery."]);
  });

  // parity: P10-115
  it("of a bundled plugin runs once", async () => {
    const { model, port, host, item } = world();
    host.change({ bundled: [{ name: "picky-cli", kind: "skill", state: "notInstalled" }] });
    void model.refresh();
    await flush();
    let answer: (result: any) => void = () => undefined;
    port.installBundled.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    void model.install("picky-cli");
    void model.install("picky-cli");
    expect([port.installBundled.mock.calls.length, item("picky-cli").isBusy, item("clipboard").isBusy]).toEqual([1, true, false]);
    answer({ ok: false, failure: { kind: "failed", detail: "Disk full" } });
    await flush();
    expect(item("picky-cli").error).toBe("Disk full");
  });

  // parity: P09-052, P09-053, P10-116
  it("replaces an edited skill only as it was reviewed, and never by Update All or Try again", async () => {
    const { model, port, host, item } = world();
    const edited = (fingerprint: string | null) => host.change({ bundled: [{ name: "picky-cli", kind: "skill", state: "outdated", modifiedSkill: { fingerprint } }] });
    edited("one");
    void model.refresh();
    await flush();
    const reviewed = item("picky-cli");
    await model.updateAll();
    expect(port.installBundled).not.toHaveBeenCalled();
    edited("two");
    await model.update(reviewed);
    expect(port.installBundled).not.toHaveBeenCalled();
    port.installBundled.mockResolvedValue({ ok: false, failure: { kind: "failed", detail: t("hub.skills.changed") } });
    await model.update(item("picky-cli"));
    expect(port.installBundled).toHaveBeenCalledWith("picky-cli", { updateOnly: true, reviewed: "two" });
    expect([item("picky-cli").error, model.canRetry()]).toEqual([t("hub.skills.changed"), false]);
  });
});

describe("several plugins", () => {
  // parity: P09-050
  it("are updated one after the other, past a failure", async () => {
    const { model, sent, answer, item } = await opened({ installed: ["clipboard", "cross-agent", "vcc-ko"], updates: ["clipboard", "cross-agent", "vcc-ko"] });
    void model.updateAll();
    await flush();
    expect([sent, model.state.value.bulk]).toEqual([["update clipboard"], { waiting: ["cross-agent", "vcc-ko"], done: 0, total: 3 }]);
    await answer("clipboard", failed);
    expect([sent.at(-1), item("clipboard").error, model.state.value.bulk?.done]).toEqual(["update cross-agent", t("hub.plugins.error.failed.update"), 1]);
    await answer("cross-agent");
    await answer("vcc-ko");
    expect([model.state.value.bulk, model.state.value.updated]).toEqual([undefined, ["cross-agent", "vcc-ko"]]);
  });

  // parity: P09-039
  it("give way: what is replaced goes first, and a removal that fails installs nothing", async () => {
    const source = "npm:new";
    const taking = { ...PLUGIN_CATALOG.plugins.find(({ id }) => id === "clipboard")!, id: "new", source, checksDuplicates: true, replaces: [`${NPM}bash-async`] };
    const { model, host, sent, answer, item } = await opened({ installed: ["bash-async"], catalog: { ...PLUGIN_CATALOG, plugins: [...PLUGIN_CATALOG.plugins, taking] } });
    host.change({ conflicts: [{ source, kind: "tool", name: "bash", ownerPath: "/b", removal: { kind: "package", source: `${NPM}bash-async` } }] });
    void model.install("new");
    await flush();
    expect([sent, item("bash-async").isBusy, item("new").isBusy]).toEqual([["remove bash-async"], true, true]);
    await answer("bash-async", failed);
    expect([sent.length, item("bash-async").isBusy, item("new").error]).toEqual([1, false, t("hub.plugins.error.failed.remove")]);
    void model.install("new");
    await flush();
    await answer("bash-async", DONE, []);
    expect(sent.at(-1)).toBe("install npm:new");
    await answer("npm:new");
    expect(item("new").success).toBe(t("hub.plugins.feedback.replaced", item("new").title));
  });

  // parity: P09-043, P09-044
  it("swap only as the user says: installing removes nothing, and a removal is checked again", async () => {
    const { model, sent, answer } = await opened({ installed: ["generative-ui"] });
    model.removeReplaced("generative-ui-to-excalidraw-v1");
    expect(sent).toEqual([]);
    model.installReplacement("generative-ui-to-excalidraw-v1");
    expect(sent).toEqual(["install npm:@ryan_nookpi/pi-skill-excalidraw"]);
    await answer("npm:@ryan_nookpi/pi-skill-excalidraw", failed);
    model.removeReplaced("generative-ui-to-excalidraw-v1");
    expect(sent).toHaveLength(1);
  });

  // parity: P09-045
  it("remember what the user keeps", async () => {
    const { model, port } = await opened({ installed: ["auto-name"] });
    model.keepUsing("auto-name-builtin-v1");
    model.keepUsing("auto-name-builtin-v1");
    expect([port.keepRecommendation.mock.calls[0], notices(model.state.value.host, model.items.value).map(({ isKept }) => isKept)]).toEqual([["auto-name-builtin-v1"], [true]]);
  });
});

describe("looking things up", () => {
  // parity: P09-012, P09-046, P22-243, P19-176
  it("reads everything again on each visit, and asks for updates at most every ten minutes, after a failure at once", async () => {
    const { model, port, clock } = world();
    port.checkUpdates.mockResolvedValueOnce({ ok: false, failure: { kind: "timedOut" } });
    const visit = async (): Promise<void> => { void model.refresh(); await flush(); };
    await visit();
    expect(model.state.value).toMatchObject({ hasCheckedUpdates: false, isCheckingUpdates: false });
    await visit();
    await visit();
    expect(port.checkUpdates).toHaveBeenCalledTimes(2);
    clock.now += 600_000;
    await visit();
    expect([port.checkUpdates.mock.calls.length, port.refresh.mock.calls.length, port.inspectConflicts.mock.calls.length, port.ensureSubagentSkills.mock.calls.length, port.subagents.load.mock.calls.length]).toEqual([3, 4, 4, 4, 4]);
  });

  // parity: P09-081
  it("lists again after the conversations reloaded, and shows only the last of two answers", async () => {
    const { model, port, reload } = await opened();
    const waiting: ((result: any) => void)[] = [];
    port.listResources.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    reload.value = { ...reload.value, finished: 1 };
    void model.refreshList();
    expect(waiting).toHaveLength(2);
    waiting[1]!({ ok: true, value: { agentDir: "/new", resources: [] } });
    waiting[0]!({ ok: true, value: { agentDir: "/old", resources: [] } });
    await flush();
    expect(model.state.value.listing.agentDir).toBe("/new");
  });

  // parity: P09-078, P11-267
  it("drops a category the other tab does not have, and clears both filters", async () => {
    const { model } = await opened();
    model.selectCategory("research");
    model.selectKind("skill");
    expect(model.state.value.category).toBeUndefined();
    model.selectCategory("content");
    model.search("x");
    model.selectKind("extension");
    expect(model.state.value.category).toBe("content");
    model.clearFilters();
    expect(model.state.value).toMatchObject({ category: undefined, query: "" });
  });
});

describe("duplicates", () => {
  const own = "npm:@ryan_nookpi/pi-extension-web-access";
  const conflicts = [
    { source: own, name: "web_search", kind: "tool", ownerPath: "/a", removal: { kind: "package", source: "npm:other" } }, { source: own, name: "web_fetch", kind: "tool", ownerPath: "/a", removal: { kind: "package", source: "npm:other" } },
    { source: own, name: "web_search", kind: "tool", ownerPath: "/x/extensions/web", removal: { kind: "trash", path: "/x/extensions/web" } }, { source: own, name: "web_search", kind: "tool", ownerPath: "/system/web" }, { source: own, name: "web_fetch", kind: "tool", ownerPath: "/system/web" },
  ] as never;
  const doubled = async () => { const made = await opened({ installed: ["web-access"] }); made.host.change({ conflicts }); await flush(); return made; };

  // parity: P09-037, P22-244, P19-178
  it("go with one press: packages through Pi and folders to the trash, each once, and what is left is named", async () => {
    const { model, port, sent, answer } = await doubled();
    void model.removeDuplicates("web-access");
    await flush();
    expect(sent).toEqual(["remove npm:other"]);
    await answer("npm:other");
    expect([sent.length, port.moveToTrash.mock.calls]).toEqual([1, [["/x/extensions/web"]]]);
    expect(model.item("web-access")!.error).toBe(t("hub.plugins.duplicate.manualRemaining", "/system/web"));
  });

  // parity: P09-037, P19-178
  it("that could not be moved are named with the reason, and the others go all the same", async () => {
    const { model, port, answer } = await doubled();
    port.moveToTrash.mockResolvedValueOnce({ ok: false, failure: { kind: "rejected", detail: "in use" } });
    void model.removeDuplicates("web-access");
    await flush();
    await answer("npm:other");
    expect(model.item("web-access")!.error).toContain("/x/extensions/web: in use");
  });
});

describe("a resource", () => {
  const notify = { id: "n", kind: "extension", origin: "local", scope: "user", source: "auto", name: "notify", path: "/e/notify", enabled: true, skills: [], tools: [], commands: [], events: [], removal: "trash", trashPath: "/e/notify" } as PluginResource;
  const listed = async () => { const made = world(); made.port.listResources.mockResolvedValue({ ok: true, value: { resources: [notify] } }); void made.model.refresh(); await flush(); return made; };

  // parity: P09-064, P22-250
  it("is switched for Picky and Pi, and one that is gone says so", async () => {
    const { model, port } = await listed();
    await model.setEnabled(notify, false);
    expect([port.setResourceEnabled.mock.calls, port.listResources.mock.calls.length]).toEqual([[["extension", "n", false]], 2]);
    port.setResourceEnabled.mockResolvedValue({ ok: false, failure: { kind: "rejected", code: "notFound", detail: "x" } });
    await model.setEnabled(notify, false);
    expect(model.state.value.resourceErrors.n).toBe(t("hub.plugins.installed.error.notFound"));
    port.setResourceEnabled.mockResolvedValue({ ok: false, failure: { kind: "rejected", detail: "settings.json is read-only" } });
    await model.setEnabled(notify, false);
    expect(model.state.value.resourceErrors.n).toBe(t("hub.plugins.installed.error.toggle"));
    expect(t("hub.plugins.installed.error.toggle")).not.toBe(t("hub.plugins.installed.error.notFound"));
  });

  // parity: P11-273, P22-250
  it("goes to the trash by the path the daemon named", async () => {
    const { model, port } = await listed();
    await model.moveToTrash({ ...notify, removal: "none" });
    expect(port.moveToTrash).not.toHaveBeenCalled();
    await model.moveToTrash(notify);
    expect([port.moveToTrash.mock.calls, model.state.value.feedback]).toEqual([[["/e/notify"]], { text: "Moved notify to the Trash.", isError: false }]);
  });

  // parity: P09-074, P22-250
  it("from outside the catalog is removed like a plugin", async () => {
    const { model, sent, answer, port } = await listed();
    const open = { ...notify, id: "p", origin: "package", source: "npm:open", name: "open", removal: "package" } as PluginResource;
    port.listResources.mockResolvedValue({ ok: true, value: { resources: [open] } });
    void model.refresh();
    await flush();
    void model.removePackage(open);
    await flush();
    expect(sent).toEqual(["remove npm:open"]);
    await answer("npm:open");
    expect(model.state.value.feedback?.text).toBe("Removed open.");
  });
});

// parity: P10-122, P09-033
it("says that the conversations miss a change only once nothing is under way", () => {
  const missing: ReloadState = { hasPendingChanges: true, isReloading: false, error: { code: "timeout" }, finished: 0 };
  expect([reloadProblem(missing), reloadProblem({ ...missing, error: { code: "sessions" } }), reloadProblem({ ...missing, error: { code: "disconnected" } }), reloadProblem({ ...missing, error: { code: "refused", message: "no socket" } })])
    .toEqual([t("status.extensions.reload.error.timeout"), "Some conversations are still using the previous plugins.", t("status.extensions.reload.error.disconnected"), "no socket"]);
  expect([reloadProblem({ ...missing, isReloading: true }), reloadProblem({ ...missing, hasPendingChanges: false }), reloadProblem({ ...missing, error: null })]).toEqual([undefined, undefined, undefined]);
});

describe("subagents", () => {
  const state: SubagentsState = { enabled: true, roles: [], deletedBuiltins: [] };

  // parity: P12-235
  it("are switched by the daemon", async () => {
    const { model, port } = await opened();
    port.subagents.setEnabled.mockResolvedValueOnce({ ok: false, failure: refused });
    await model.subagents.setEnabled(false);
    expect(model.subagents.view.value.toggleProblem).toBe(t("hub.subagents.error.toggle"));
    port.subagents.setEnabled.mockResolvedValueOnce({ ok: true, value: { ...state, enabled: false } });
    await model.subagents.setEnabled(false);
    expect(model.subagents.view.value.state?.enabled).toBe(false);
  });

  // parity: P12-231, P12-236, P23-203
  it("put a refusal beside the field it is about", () => {
    const at = (code: any, description?: string) => roleProblem({ kind: "rejected", code, detail: "x" }, "save", description).field;
    expect([at("invalid_name"), at("name_taken"), at("missing_description"), at("missing_prompt"), at("too_long", "x".repeat(301)), at("too_long", "x"), at("not_found")]).toEqual(["name", "name", "description", "prompt", "description", "prompt", "general"]);
    expect(roleProblem({ kind: "timedOut" }, "delete").message).toBe(t("hub.plugins.error.timeout"));
    expect(new Set(["invalid_name", "name_taken", "missing_description", "missing_prompt", "too_long", "not_found", "builtin_name"].map((code) => roleProblem({ kind: "rejected", code: code as never, detail: "x" }, "save").message)).size).toBe(7);
    // What the page never asks for, a built-in name to bring back that is none, has the action's own sentence.
    expect(roleProblem({ kind: "rejected", code: "not_builtin", detail: "x" }, "restore").message).toBe(t("hub.subagents.error.restore"));
    expect(roleProblem(refused, "restore").message).toBe(t("hub.subagents.error.restore"));
  });

  // parity: P12-229
  it("save a role only when something changed and nothing is empty", () => {
    const role = { name: "own", description: "d", tier: "fast", prompt: "p", builtin: false, modified: false, usedBySkills: [] } as const;
    const draft = (part = {}) => ({ name: "own", description: "d", tier: "fast" as const, prompt: "p", ...part });
    expect([canSubmit(draft(), { ...role, usedBySkills: [] }), canSubmit(draft({ prompt: "q" }), { ...role, usedBySkills: [] }), canSubmit(draft({ prompt: " " }), { ...role, usedBySkills: [] }), canSubmit(draft(), undefined), canSubmit(draft({ description: "" }), undefined)]).toEqual([false, true, false, true, false]);
  });
});
