/** Changes and their results (`PickyHubPluginCatalogTests`, `PickyPluginReloadControllerTests`, `PickyHubSubagentsTests`). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { packageFailureText } from "./model/failure";
import { createReloader, needsAttention } from "./model/reload";
import { createPlugins } from "./model/store";
import { canSubmit, roleProblem, type SubagentsState } from "./model/subagents";
import type { PackageResult, PluginResource, PluginsPort } from "./model/types";
import { isShownBy } from "./PluginsPage";
import { DONE } from "./shared/result";

beforeEach(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterEach(() => { vi.useRealTimers(); });

const flush = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
const NPM = "npm:@ryan_nookpi/pi-extension-";
const failed: PackageResult = { ok: false, failure: { kind: "rejected", detail: "npm ERR!" } };
const refused = { kind: "rejected", detail: "x" } as const;

/** A Host whose package commands wait until the test answers them. */
function world({ installed = [] as string[], updates = [] as string[] } = {}) {
  const sent: string[] = [];
  const answers = new Map<string, (result: PackageResult) => void>();
  let packages = installed.map((name) => NPM + name);
  const port = {
    readPackages: vi.fn(async () => ({ packages, manifests: {} })), readBundled: vi.fn(async () => [] as any[]), ensureSubagentSkills: vi.fn(async () => false),
    runPackage: (operation: string, source: string) => { sent.push(`${operation} ${source.replace(NPM, "")}`); return new Promise<PackageResult>((resolve) => answers.set(source.replace(NPM, ""), resolve)); },
    checkUpdates: vi.fn(async () => ({ ok: true, value: { sources: updates.map((name) => NPM + name), latestVersions: {} } }) as any), inspectConflicts: vi.fn(async (): Promise<any> => ({ ok: true, value: [] })),
    installBundled: vi.fn(async (): Promise<any> => DONE), removeBundled: vi.fn(async () => DONE), setFeature: vi.fn(async () => DONE), compareSkill: async () => undefined, openSkill: async () => true,
    listResources: vi.fn(async (): Promise<any> => ({ ok: true, value: { resources: [] } })), setResourceEnabled: vi.fn(async (): Promise<any> => DONE), isFolder: async () => true, moveToTrash: vi.fn(async (): Promise<any> => DONE), projectFolders: async () => [],
    open: () => undefined, reveal: () => undefined, keepRecommendations: vi.fn(), subagents: { load: vi.fn(() => new Promise(() => undefined)), setEnabled: vi.fn() } as any,
  } satisfies PluginsPort;
  const broadcast = vi.fn(async (_id: string) => 1);
  const reloader = createReloader({ broadcast });
  const clock = { now: 0 };
  const model = createPlugins(port, reloader, { now: () => clock.now });
  const answer = async (name: string, result: PackageResult = DONE, next?: string[]): Promise<void> => { if (next) packages = next.map((other) => NPM + other); answers.get(name)!(result); await flush(); };
  return { port, model, reloader, broadcast, sent, answer, clock, item: (id: string) => model.item(id)! };
}
const opened = async (options?: Parameters<typeof world>[0]) => { const made = world(options); void made.model.refresh(); await flush(); return made; };

describe("one plugin's change", () => {
  // parity: P09-024, P09-025, P09-027, P11-271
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

  // parity: P09-027
  it("words each failure by its cause", () => {
    const text = (failure: any, changed?: boolean) => packageFailureText("install", { ok: false, failure, changed });
    const texts = [text({ ...refused, code: "duplicate" }), text({ ...refused, code: "held" }), text({ ...refused, code: "timeout" }), text({ kind: "disconnected" }), text(refused, true), text(refused)];
    expect(texts).toEqual(["hub.plugins.error.duplicate", "hub.plugins.error.held", "hub.plugins.error.timeout", "hub.plugins.error.disconnected", "hub.plugins.error.partial", "hub.plugins.error.failed.install"].map((key) => t(key)));
    expect(text({ kind: "timedOut" })).toBe(t("hub.plugins.error.timeout"));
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

  // parity: P09-028, P09-032, P10-119
  it("reaches the conversations by itself, also when it failed half way, but not when nothing changed", async () => {
    const { model, answer, broadcast, item } = await opened();
    void model.install("clipboard");
    await answer("clipboard", failed);
    expect(broadcast).not.toHaveBeenCalled();
    model.retry();
    await answer("clipboard", { ...failed, changed: true } as PackageResult, ["clipboard"]);
    expect([broadcast.mock.calls.length, item("clipboard").isInstalled, item("clipboard").error]).toEqual([1, true, t("hub.plugins.error.partial")]);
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
  it("shows the set-up of background scheduling as progress and does not touch the conversations", async () => {
    const { model, answer, broadcast, item } = await opened({ installed: ["cron"] });
    void model.setUp("cron");
    expect(item("cron").progress).toBe("Setting up background scheduling\u2026");
    await answer("cron");
    expect([item("cron").progress, item("cron").success, broadcast.mock.calls.length]).toEqual([undefined, "Cron background scheduling setup verified.", 0]);
  });

  // parity: P09-031, P10-117
  it("of a feature only sets a setting", async () => {
    const { model, port, broadcast, item } = world();
    port.readBundled.mockResolvedValue([{ name: "picky-auto-delivery", kind: "feature", status: { state: "notInstalled" } }]);
    void model.refresh();
    await flush();
    await model.install("picky-auto-delivery");
    expect([port.setFeature.mock.calls, port.installBundled.mock.calls.length, broadcast.mock.calls.length, item("picky-auto-delivery").success]).toEqual([[["picky-auto-delivery", true]], 0, 0, "Installed Auto delivery."]);
  });

  // parity: P10-115
  it("of a bundled plugin runs once and applies like any other", async () => {
    const { model, port, broadcast, item } = world();
    port.readBundled.mockResolvedValue([{ name: "picky-cli", kind: "skill", status: { state: "notInstalled" } }]);
    void model.refresh();
    await flush();
    let answer: (result: any) => void = () => undefined;
    port.installBundled.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    void model.install("picky-cli");
    void model.install("picky-cli");
    expect([port.installBundled.mock.calls.length, item("picky-cli").isBusy, item("clipboard").isBusy]).toEqual([1, true, false]);
    answer({ ok: false, failure: { kind: "failed", detail: "Disk full" } });
    await flush();
    expect([item("picky-cli").error, broadcast.mock.calls.length]).toEqual(["Disk full", 0]);
  });

  // parity: P09-052, P09-053, P10-116
  it("replaces an edited skill only as it was reviewed, and never by Update All or Try again", async () => {
    const { model, port, item } = world();
    const row = (fingerprint: string | null) => [{ name: "picky-cli", kind: "skill", status: { state: "outdated" }, modifiedSkill: { fingerprint } }];
    port.readBundled.mockResolvedValue(row("one"));
    void model.refresh();
    await flush();
    const reviewed = item("picky-cli");
    await model.updateAll();
    expect(port.installBundled).not.toHaveBeenCalled();
    port.readBundled.mockResolvedValue(row("two"));
    void model.refresh();
    await flush();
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
    const { model, port, sent, answer } = world({ installed: ["bash-async"] });
    const source = "npm:new";
    const own = createPlugins(port, createReloader({ broadcast: async () => 0 }), { catalog: [...model.state.value.catalog, { ...model.state.value.catalog[8]!, id: "new", source, checksDuplicates: true, replaces: [`${NPM}bash-async`] }] });
    port.inspectConflicts.mockResolvedValue({ ok: true, value: [{ source, kind: "tool", name: "bash", ownerPath: "/b", removal: { kind: "package", source: `${NPM}bash-async` } }] });
    void own.refresh();
    await flush();
    void own.install("new");
    await flush();
    expect([sent, own.item("bash-async")!.isBusy, own.item("new")!.isBusy]).toEqual([["remove bash-async"], true, true]);
    await answer("bash-async", failed);
    expect([sent.length, own.item("bash-async")!.isBusy, own.item("new")!.error]).toEqual([1, false, t("hub.plugins.error.failed.remove")]);
    void own.install("new");
    await flush();
    await answer("bash-async", DONE, []);
    expect(sent.at(-1)).toBe("install npm:new");
    await answer("npm:new");
    expect(own.item("new")!.success).toBe(t("hub.plugins.feedback.replaced", own.item("new")!.title));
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
    expect([port.keepRecommendations.mock.calls, model.state.value.kept.has("auto-name-builtin-v1")]).toEqual([[[["auto-name-builtin-v1"]]], true]);
  });
});

describe("looking things up", () => {
  // parity: P09-012, P09-046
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
    expect([port.checkUpdates.mock.calls.length, port.readPackages.mock.calls.length, port.inspectConflicts.mock.calls.length, port.ensureSubagentSkills.mock.calls.length, port.subagents.load.mock.calls.length]).toEqual([3, 4, 4, 4, 4]);
  });

  // parity: P09-036
  it("asks about duplicates only where the daemon can tell, and the newest answer counts", async () => {
    const { model, port, item } = world();
    const waiting: ((result: any) => void)[] = [];
    port.inspectConflicts.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    void model.refresh();
    void model.refresh();
    await flush();
    const [sources] = port.inspectConflicts.mock.calls[0] as unknown as [string[]];
    expect([sources.includes(`${NPM}web-access`), sources.includes(`${NPM}clipboard`)]).toEqual([true, false]);
    const found = (ownerPath: string) => ({ ok: true, value: [{ source: `${NPM}web-access`, kind: "tool", name: "x", ownerPath }] });
    waiting[1]!(found("/new"));
    waiting[0]!(found("/old"));
    await flush();
    expect(item("web-access").conflicts[0]!.ownerPath).toBe("/new");
    void model.refresh();
    await flush();
    waiting[2]!({ ok: false, failure: { kind: "timedOut" } });
    await flush();
    expect(item("web-access").conflicts).toHaveLength(1);
  });

  // parity: P09-081
  it("lists again after the conversations reloaded, and shows only the last of two answers", async () => {
    const { model, port, reloader } = await opened();
    const waiting: ((result: any) => void)[] = [];
    port.listResources.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    reloader.noteChanged();
    await flush();
    reloader.receive({ type: "pluginsReloaded", failedCount: 0 });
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

describe("a resource", () => {
  const notify = { id: "n", kind: "extension", origin: "local", scope: "user", source: "auto", name: "notify", path: "/e/notify", enabled: true, skills: [], tools: [], commands: [], events: [], removal: "trash", trashPath: "/e/notify" } as PluginResource;
  const listed = async () => { const made = world(); made.port.listResources.mockResolvedValue({ ok: true, value: { resources: [notify] } }); void made.model.refresh(); await flush(); return made; };

  // parity: P09-064
  it("is switched for Picky and Pi, and one that is gone says so", async () => {
    const { model, port, broadcast } = await listed();
    await model.setEnabled(notify, false);
    expect([port.setResourceEnabled.mock.calls, broadcast.mock.calls.length, port.listResources.mock.calls.length]).toEqual([[["extension", "n", false]], 1, 2]);
    port.setResourceEnabled.mockResolvedValue({ ok: false, failure: { kind: "rejected", code: "notFound", detail: "x" } });
    await model.setEnabled(notify, false);
    expect([model.state.value.resourceErrors.n, broadcast.mock.calls.length]).toEqual([t("hub.plugins.installed.error.notFound"), 1]);
  });

  // parity: P11-273
  it("goes to the trash by the path the daemon named", async () => {
    const { model, port } = await listed();
    await model.moveToTrash({ ...notify, removal: "none" });
    expect(port.moveToTrash).not.toHaveBeenCalled();
    await model.moveToTrash(notify);
    expect([port.moveToTrash.mock.calls, model.state.value.feedback]).toEqual([[["/e/notify"]], { text: "Moved notify to the Trash.", isError: false }]);
  });

  // parity: P09-074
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

describe("applying changes", () => {
  const reload = () => {
    let deliver: (count: number) => void = () => undefined;
    let refuse: (error: Error) => void = () => undefined;
    const broadcast = vi.fn((_id: string) => new Promise<number>((resolve, reject) => { [deliver, refuse] = [resolve, reject]; }));
    let id = 0;
    const reloader = createReloader({ broadcast }, () => `id-${++id}`);
    return { reloader, broadcast, deliver: async (count: number) => { deliver(count); await flush(); }, refuse: async (text: string) => { refuse(new Error(text)); await flush(); }, answer: (part: object = {}) => reloader.receive({ type: "pluginsReloaded", requestId: `id-${id}`, failedCount: 0, ...part }) };
  };

  // parity: P10-121
  it("is done when every daemon that got it answered, early answers included", async () => {
    const { reloader, deliver, answer } = reload();
    reloader.noteChanged();
    answer();
    expect(reloader.state.value.isReloading).toBe(true);
    answer({ requestId: "another" });
    await deliver(2);
    expect(reloader.state.value.isReloading).toBe(true);
    answer();
    expect(reloader.state.value).toMatchObject({ isReloading: false, hasPendingChanges: false, finished: 1 });
    void reloader.reload();
    await deliver(0);
    expect(reloader.state.value.finished).toBe(2);
  });

  // parity: P10-120
  it("follows a change made meanwhile with exactly one more", async () => {
    const { reloader, broadcast, deliver, answer } = reload();
    reloader.noteChanged();
    reloader.noteChanged();
    reloader.noteChanged();
    await deliver(1);
    answer();
    expect(broadcast).toHaveBeenCalledTimes(2);
    await deliver(1);
    answer();
    expect([broadcast.mock.calls.length, reloader.state.value.hasPendingChanges]).toEqual([2, false]);
  });

  // parity: P10-122, P09-033
  it("shows only what went wrong", async () => {
    vi.useFakeTimers();
    const { reloader, broadcast, deliver, refuse, answer } = reload();
    reloader.noteChanged();
    expect(needsAttention(reloader.state.value)).toBe(false);
    await deliver(1);
    vi.advanceTimersByTime(60_000);
    expect([needsAttention(reloader.state.value), reloader.state.value.error]).toEqual([true, t("status.extensions.reload.error.timeout")]);
    void reloader.reload();
    await deliver(1);
    answer({ failedCount: 1 });
    expect([needsAttention(reloader.state.value), reloader.state.value.error, broadcast.mock.calls.length]).toEqual([true, "Some conversations are still using the previous plugins.", 2]);
    void reloader.reload();
    await refuse("no socket");
    expect(reloader.state.value.error).toBe("no socket");
    void reloader.reload();
    reloader.receive({ type: "error", commandId: "other", message: "x" });
    expect(reloader.state.value.isReloading).toBe(true);
    reloader.receive({ type: "disconnected" });
    expect(reloader.state.value.error).toBe(t("status.extensions.reload.error.disconnected"));
  });

  // parity: P10-123
  it("is tried again when the daemon is back, but not when a conversation failed", async () => {
    const { reloader, broadcast, deliver, answer } = reload();
    reloader.noteChanged();
    reloader.receive({ type: "disconnected" });
    reloader.receive({ type: "connected" });
    expect(broadcast).toHaveBeenCalledTimes(2);
    await deliver(1);
    answer({ failedCount: 1 });
    reloader.receive({ type: "connected" });
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  // parity: P10-119
  it("starts with a change of mcp.json, whoever made it", () => {
    const { reloader, broadcast } = reload();
    reloader.receive({ type: "mcpServersChanged" });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe("subagents", () => {
  const state: SubagentsState = { enabled: true, roles: [], deletedBuiltins: [] };

  // parity: P12-235
  it("are switched by the daemon, and only then applied to the conversations", async () => {
    const { model, port, broadcast } = await opened();
    port.subagents.setEnabled.mockResolvedValueOnce({ ok: false, failure: refused });
    await model.subagents.setEnabled(false);
    expect([model.subagents.view.value.toggleProblem, broadcast.mock.calls.length]).toEqual([t("hub.subagents.error.toggle"), 0]);
    port.subagents.setEnabled.mockResolvedValueOnce({ ok: true, value: { ...state, enabled: false } });
    await model.subagents.setEnabled(false);
    expect([model.subagents.view.value.state?.enabled, broadcast.mock.calls.length]).toEqual([false, 1]);
  });

  // parity: P12-231, P12-236
  it("put a refusal beside the field it is about", () => {
    const at = (code: any, description?: string) => roleProblem({ kind: "rejected", code, detail: "x" }, "save", description).field;
    expect([at("invalid_name"), at("name_taken"), at("missing_description"), at("missing_prompt"), at("too_long", "x".repeat(301)), at("too_long", "x"), at("not_found")]).toEqual(["name", "name", "description", "prompt", "description", "prompt", "general"]);
    expect(roleProblem({ kind: "timedOut" }, "delete").message).toBe(t("hub.plugins.error.timeout"));
    expect(roleProblem(refused, "restore").message).toBe(t("hub.subagents.error.restore"));
  });

  // parity: P12-229
  it("save a role only when something changed and nothing is empty", () => {
    const role = { name: "own", description: "d", tier: "fast", prompt: "p", builtin: false, modified: false, usedBySkills: [] } as const;
    const draft = (part = {}) => ({ name: "own", description: "d", tier: "fast" as const, prompt: "p", ...part });
    expect([canSubmit(draft(), { ...role, usedBySkills: [] }), canSubmit(draft({ prompt: "q" }), { ...role, usedBySkills: [] }), canSubmit(draft({ prompt: " " }), { ...role, usedBySkills: [] }), canSubmit(draft(), undefined), canSubmit(draft({ description: "" }), undefined)]).toEqual([false, true, false, true, false]);
  });
});
