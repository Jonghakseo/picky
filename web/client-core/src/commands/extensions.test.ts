/** Plugins, integrations, memory, and remote access, from the Host's frames to a page and back. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HOST_APP_SETTINGS_ENV } from "@src/host/app-settings-wiring";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { decidePlugins, type DecisionInput } from "@src/host/plugins/decisions";
import { hostEnvironment } from "../launcher/host-program";
import type { ClientCoreOptions } from "../client-core";
import type { CommandName, Topic } from "../page/protocol";
import type { SentCommand } from "../testing/fake-host";
import { until } from "../testing/fake-host";
import { fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { FakeShell } from "../testing/fake-shell";

const NPM = "npm:@ryan_nookpi/pi-extension-";
const PRESENTER = { onUnacknowledged: () => {} };
type Reply = (frame: Record<string, unknown>) => void;

/** A Host that answers by command type. What a handler sends comes before the `ack`. */
async function world(answers: Record<string, (command: SentCommand, reply: Reply) => "handled" | void> = {}, options: Partial<ClientCoreOptions> = {}, topics: Topic[] = []) {
  const host = await fakeHost();
  const disk: Pick<DecisionInput, "packages" | "bundled"> = { packages: {}, bundled: [] };
  const all: typeof answers = {
    getPluginCatalog: ({ id }, reply) => reply({ type: "pluginCatalogResult", commandId: id, result: { kind: "catalog", catalog: PLUGIN_CATALOG } }),
    readPluginStates: ({ id, language }, reply) => reply({ type: "pluginCatalogResult", commandId: id, result: { kind: "states", states: decidePlugins(PLUGIN_CATALOG, { ...disk, language: String(language) }) } }),
    reloadPlugins: ({ id }, reply) => { reply({ type: "commandFanout", commandId: id, daemonCount: 1 }); reply({ type: "pluginsReloaded", requestId: id, failedCount: 0 }); },
    ...answers,
  };
  // The Host's catalog service ends a question with its result, without an `ack`.
  host.answer = (command, reply) => {
    let isResult = false;
    const outcome = all[command.type]?.(command, (frame) => { isResult ||= frame.type === "pluginCatalogResult"; reply(frame); });
    return isResult ? "handled" : outcome;
  };
  const page = startCore(host, options);
  for (const topic of topics) page.client.subscribe(topic, () => {});
  await listed(page);
  const plugin = (id: string) => state(page, "plugins").states?.plugins.find((entry) => entry.id === id);
  return { host, disk, page, plugin, sent: (type: string) => host.commandsOf(type).map(({ id: _id, protocolVersion: _version, type: _type, ...args }) => args) };
}
const completed = (part: Record<string, unknown> = {}) => ({ id }: SentCommand, reply: Reply) => reply({ type: "packageOperationCompleted", requestId: id, ok: true, ...part });

// parity: P09-024, P09-028, P10-119, P22-245, P23-198
it("installs a package past its progress, shows the new state before the result, and tells the conversations", async () => {
  const { page, disk, plugin, sent } = await world({
    installPackage: (command, reply) => {
      reply({ type: "packageOperationProgress", requestId: command.id, message: "npm" });
      disk.packages = { clipboard: { source: `${NPM}clipboard`, isPinned: false, version: "1.0.0" } };
      completed()(command, reply);
    },
  }, {}, ["plugins"]);
  await until("the catalog came because somebody looked", () => plugin("clipboard") !== undefined);
  expect(plugin("clipboard")).toMatchObject({ isInstalled: false, canInstall: true });
  expect(await run(page, "plugins.runPackage", { operation: "install", source: `${NPM}clipboard` })).toEqual({ ok: true });
  expect(plugin("clipboard")).toMatchObject({ isInstalled: true, version: "1.0.0" });
  await until("the reload ended", () => state(page, "plugins").reload.finished === 1);
  expect(sent("reloadPlugins")).toHaveLength(1);
});

// parity: P09-027, P09-032
it("gives a package's failure with its code, and applies it only when files had changed", async () => {
  let failure: Record<string, unknown> = { ok: false, errorCode: "duplicate", errorMessage: "npm ERR!" };
  const { page, sent } = await world({ installPackage: (command, reply) => completed(failure)(command, reply) }, {}, ["plugins"]);
  const install = () => run(page, "plugins.runPackage", { operation: "install", source: `${NPM}clipboard` });
  expect(await install()).toEqual({ ok: false, errorCode: "duplicate", message: "npm ERR!", isChanged: false });
  expect(sent("reloadPlugins")).toHaveLength(0);
  failure = { ok: false, errorMessage: "half way", packageChanged: true };
  expect(await install()).toEqual({ ok: false, message: "half way", isChanged: true });
  expect(sent("reloadPlugins")).toHaveLength(1);
});

// parity: P09-046, P09-035, P09-006, P23-198
it("decides anew for updates, second copies, and what a card is doing, without asking the Host again", async () => {
  const web = `${NPM}web-access`;
  const { page, disk, plugin, sent } = await world({
    checkPackageUpdates: ({ id }, reply) => reply({ type: "packageUpdatesAvailable", commandId: id, sources: [`${NPM}clipboard`], latestVersions: { [`${NPM}clipboard`]: "2.0.0" } }),
    inspectPackageConflicts: ({ id }, reply) => reply({ type: "packageConflicts", commandId: id, conflicts: [{ source: web, kind: "tool", name: "web_search", ownerPath: "/other" }] }),
    updatePackage: completed(),
  });
  disk.packages = { clipboard: { source: `${NPM}clipboard`, isPinned: false } };
  page.client.subscribe("plugins", () => {});
  await until("the states came", () => plugin("clipboard") !== undefined);
  await run(page, "plugins.checkUpdates", {});
  await run(page, "plugins.inspectConflicts", {});
  expect([plugin("clipboard")?.hasUpdate, plugin("web-access")?.canInstall, plugin("web-access")?.blockingOwners]).toEqual([true, false, ["/other"]]);
  const [asked] = sent("inspectPackageConflicts") as Array<{ sources: string[] }>;
  expect([asked!.sources.includes(web), asked!.sources.includes(`${NPM}clipboard`)]).toEqual([true, false]);
  await run(page, "plugins.setActivity", { busy: ["auto-name"], failed: [], succeeded: [] });
  expect(plugin("auto-name")?.isVisible).toBe(true);
  expect(sent("readPluginStates")).toHaveLength(1);
  await run(page, "plugins.runPackage", { operation: "update", source: `${NPM}clipboard` });
  expect([plugin("clipboard")?.hasUpdate, state(page, "plugins").updates]).toEqual([false, { sources: [], latestVersions: { [`${NPM}clipboard`]: "2.0.0" } }]);
});

// parity: P09-045, P10-116
it("follows the Host: kept advice arrives as a patch, and an edited skill is refused with the Host's code", async () => {
  const { host, disk, page } = await world({
    installBundledPlugin: ({ id }, reply) => { reply({ type: "error", commandId: id, code: "bundledPluginChanged", message: "The skill changed." }); return "handled"; },
  });
  disk.packages = { "auto-name": { source: `${NPM}auto-name`, isPinned: false } };
  page.client.subscribe("plugins", () => {});
  await until("the advice is there", () => state(page, "plugins").states?.advice[0]?.isKept === false);
  host.broadcast({ type: "pluginCatalogSnapshot", revision: 2, seeded: false, keptRecommendations: ["auto-name-builtin-v1"] });
  await until("it is kept", () => state(page, "plugins").states?.advice[0]?.isKept === true);
  expect(await page.client.command("plugins.installBundled", { name: "picky-cli", updateOnly: true, reviewed: "one" })).toMatchObject({ ok: false, error: { code: "bundledPluginChanged" } });
});

// parity: P11-273, P09-070
it("opens and moves only what a listing named", async () => {
  const shell = new FakeShell();
  const notify = { id: "n", kind: "extension", path: "/e/notify", baseDir: "/e", trashPath: "/e/notify" };
  const { page, sent } = await world({ listPluginResources: ({ id }, reply) => reply({ type: "pluginResourceList", commandId: id, ok: true, live: false, agentDir: "/agent", resources: [notify] }) }, { shell });
  expect(await page.client.command("plugins.trash", { path: "/e/notify" })).toMatchObject({ ok: false, error: { code: "notListed" } });
  expect(await page.client.command("plugins.openSkill", { name: "picky-cli" })).toMatchObject({ ok: false, error: { code: "notListed" } });
  await run(page, "plugins.listResources", {});
  await run(page, "plugins.trash", { path: "/e/notify" });
  await run(page, "plugins.reveal", { path: "/e/notify" });
  await run(page, "plugins.openSkill", { name: "picky-cli" });
  expect(await page.client.command("plugins.openFolder", { path: "/etc" })).toMatchObject({ ok: false, error: { code: "notListed" } });
  expect(sent("trashPluginResource")).toMatchObject([{ path: "/e/notify" }]);
  expect(shell.calls).toEqual([["revealFile", "/e/notify"], ["openFile", join("/agent", "skills", "picky-cli", "SKILL.md")]]);
});

// parity: P12-235, P12-231
it("switches subagents for the conversations, and refuses a role with the daemon's reason", async () => {
  const subagents = { enabled: false, roles: [], deletedBuiltins: [] };
  const { page, sent } = await world({
    setSubagentsEnabled: ({ id }, reply) => reply({ type: "subagentsResult", commandId: id, ok: true, state: subagents }),
    saveSubagentRole: ({ id }, reply) => reply({ type: "subagentsResult", commandId: id, ok: false, errorCode: "name_taken", errorMessage: "taken" }),
  });
  expect(await run(page, "subagents.setEnabled", { enabled: false })).toEqual(subagents);
  expect(await page.client.command("subagents.saveRole", { name: "own", description: "d", tier: "fast", prompt: "p" })).toMatchObject({ ok: false, error: { code: "name_taken" } });
  expect(sent("reloadPlugins")).toHaveLength(1);
});

// parity: P22-234, P22-235, P22-231, P09-095
it("signs in through the browser: Google's page is opened only for a sign-in under way, and its end has a reason", async () => {
  const shell = new FakeShell();
  const auth = (id: string, url = "https://accounts.google.com/o") => ({ type: "connectorAuthUrlRequested", requestId: id, connectorId: "google", url });
  const { host, page, sent } = await world({
    connectConnector: ({ id }, reply) => {
      reply(auth(id));
      reply(auth(id, "file:///etc/passwd"));
      reply({ type: "connectorOperationCompleted", requestId: id, operation: "connect", connectorId: "google", ok: false, errorCode: "denied", errorMessage: "no" });
    },
    listConnectors: ({ id }, reply) => reply({ type: "connectorList", commandId: id, ok: true, connectors: [{ id: "google", state: "partial" }] }),
  }, { shell }, ["connectors"]);
  host.broadcast(auth("nobody-waits"));
  await settled(page);
  expect(await page.client.command("connectors.connect", { id: "google", googleServices: ["docs"] })).toMatchObject({ ok: false, error: { code: "denied" } });
  expect(shell.calls).toEqual([["openUrl", "https://accounts.google.com/o"]]);
  await run(page, "connectors.list", {});
  await settled(page);
  expect(state(page, "connectors").connectors).toEqual([{ id: "google", state: "partial" }]);
  expect(sent("rememberConnectors")).toEqual([{ connectors: [{ id: "google", state: "partial" }] }]);
  host.broadcast({ type: "connectorsChanged" });
  await until("the page hears of it", () => state(page, "connectors").changes === 1);
});

// parity: P09-216, P09-217, P23-281
it("tells a daemon that is silent from a connection that is gone", async () => {
  const { host, page } = await world({ setGmailClient: () => "handled", listMemories: () => "handled" });
  const waiting = page.client.command("connectors.setGmailClient", { clientJson: "{}" });
  const listing = page.client.command("memory.list", {});
  await until("both were sent", () => host.commandsOf("listMemories").length === 1);
  host.dropClients();
  expect(await waiting).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true, noAnswer: "disconnected" } });
  expect(await listing).toMatchObject({ ok: false, error: { noAnswer: "disconnected" } });
});

// parity: P10-119, P22-238, P22-239
it("applies a changed mcp.json to the conversations as the user's desktop, and leaves that to the desktop otherwise", async () => {
  const proposal = { id: "p", name: "sentry", secrets: [{ path: "env.TOKEN" }] };
  for (const [options, reloads] of [[{ presenter: PRESENTER }, 1], [{}, 0]] as const) {
    const { host, page, sent } = await world({
      applyMcpServerProposal: ({ id }, reply) => reply({ type: "mcpServerOperationCompleted", requestId: id, operation: "applyProposal", name: "sentry", ok: true, state: "needs-auth", toolCount: 0 }),
      addMcpServer: ({ id }, reply) => reply({ type: "mcpServerOperationCompleted", requestId: id, operation: "add", name: "x", ok: false, errorCode: "duplicate" }),
    }, options, ["mcp"]);
    host.broadcast({ type: "mcpServerProposalsChanged", proposals: [proposal] });
    host.broadcast({ type: "mcpServersChanged" });
    await until("the page hears of both", () => state(page, "mcp").changes === 1);
    expect(state(page, "mcp").proposals).toEqual([proposal]);
    await settled(page);
    expect(sent("reloadPlugins")).toHaveLength(reloads);
    expect(await run(page, "mcp.applyProposal", { proposalId: "p", secrets: { "env.TOKEN": "s" }, scope: "main" })).toEqual({ name: "sentry", needsSignIn: true, toolCount: 0 });
    expect(await page.client.command("mcp.add", { name: "x", configJson: "{}", scope: "all" })).toMatchObject({ ok: false, error: { code: "duplicate" } });
  }
});

// parity: P09-203
it("shows a cleanup the daemon ran by itself, and a refused one's state before its refusal", async () => {
  const cleanup = (enabled: boolean) => ({ available: true, enabled, rules: [] });
  const { host, page } = await world({ runMemoryDreaming: ({ id }, reply) => reply({ type: "memoryDreamingState", commandId: id, ok: false, errorMessage: "busy", state: cleanup(false) }) }, {}, ["memory"]);
  host.broadcast({ type: "memoryDreamingState", ok: true, state: cleanup(true) });
  await until("it is shown", () => state(page, "memory").cleanup?.enabled === true);
  expect(await page.client.command("memory.cleanup.run", {})).toMatchObject({ ok: false, error: { code: "failed", message: "busy" } });
  expect(state(page, "memory").cleanup?.enabled).toBe(false);
  host.dropClients();
  await until("nothing it said still holds", () => page.client.state("memory")?.cleanup === null);
});

// parity: P24-065, P24-066, P24-094, P24-096
it("opens one-time addresses through the shell, never through a page, and only the kind it was told", async () => {
  const shell = new FakeShell();
  const { host, page, sent } = await world({}, { shell, presenter: PRESENTER }, ["remote", "remoteActivity"]);
  const [registration] = host.commandsOf("registerAppCapabilities").slice(-1);
  expect(registration!.capabilities).toContain("remoteAccess");
  host.broadcast({ type: "remoteAccessSnapshot", revision: 1, state: { gateway: { kind: "running", port: 1 } } });
  host.broadcast({ type: "remoteAccessActivity", entries: [], hasMore: true, isLoading: false });
  for (const [target, url] of [["browser", "http://127.0.0.1:1/#k"], ["browser", "http://evil.example/"], ["telegram", "https://t.me/bot?start=x"], ["telegram", "https://t.me.evil.example/"]]) host.broadcast({ type: "remoteAccessOpen", target, url });
  host.broadcast({ type: "remoteAccessPageRequested" });
  await until("the page is asked for", () => shell.calls.some(([name]) => name === "openWindow"));
  expect(shell.calls).toEqual([["openUrl", "http://127.0.0.1:1/#k"], ["openUrl", "https://t.me/bot?start=x"], ["openWindow", { kind: "hub", page: "remote" }]]);
  await until("the topics have it", () => state(page, "remoteActivity").activity?.hasMore === true);
  expect(JSON.stringify(state(page, "remote"))).not.toContain("#k");
  await run(page, "remote.pairing.decide", { requestId: "r", approve: true });
  await run(page, "remote.telegram.openLink", {});
  expect([sent("decideRemotePairing"), sent("openTelegramOwnerLink")]).toEqual([[{ requestId: "r", approve: true }], [{}]]);
});

// parity: P24-032
it("neither draws nor says a turn that a phone started", async () => {
  const { host, page } = await world({}, { presenter: PRESENTER }, ["presentation"]);
  await until("the presenter is there", () => state(page, "presentation").attached);
  host.broadcast({ type: "remoteMainInput", contextId: "context-phone", text: "hi" });
  host.broadcast({ type: "mainNarrationChunk", contextId: "context-phone", text: "Silent." });
  host.broadcast({ type: "pointerOverlayRequested", request: { contextId: "context-phone" } });
  host.broadcast({ type: "mainNarrationChunk", contextId: "context-here", text: "Spoken." });
  await until("the desktop's own turn is told", () => state(page, "presentation").events.length > 0);
  expect(state(page, "presentation").events.map(({ event }) => event)).toEqual([{ type: "mainNarrationChunk", contextId: "context-here", text: "Spoken." }]);
});

it("sends every plain remote command under a name the Host knows", async () => {
  const { RemoteAccessCommandSchema } = await import("@src/host/remote-access-protocol");
  const { host, page } = await world();
  const names = ["restartGateway", "openInBrowser", "recheckTools", "tailscale.recheck", "tailscale.openApp", "tailscale.openDownload", "quickTunnel.restart", "quickTunnel.recheck", "quickTunnel.dismissChange", "releaseLock", "pairing.start", "pairing.close", "telegram.removeToken", "telegram.requestLink", "telegram.openLink", "telegram.dismissApproval", "telegram.disconnectOwner", "activity.reload", "activity.loadMore"];
  const before = host.commands.length;
  for (const name of names) await run(page, `remote.${name}` as Extract<CommandName, "remote.releaseLock">, {});
  const sent = host.commands.slice(before);
  expect(new Set(sent.map(({ type }) => type)).size).toBe(names.length);
  for (const command of sent) expect(RemoteAccessCommandSchema.safeParse(command).success, command.type).toBe(true);
});

// parity: P24-014
it("starts its own Host as the one that keeps the settings and runs remote access", async () => {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-environment-"));
  try {
    const environment = hostEnvironment({ base: {}, supportDir, token: "t", build: { id: "b", version: "1" } as never, runId: "r" });
    expect(environment[HOST_APP_SETTINGS_ENV]).toBe("host");
  } finally {
    await rm(supportDir, { recursive: true, force: true });
  }
});

// parity: P09-036
it("keeps the later of two looks for second copies, whichever is answered first", async () => {
  const source = `${NPM}web-access`;
  const waiting: Array<(ownerPath: string) => void> = [];
  const { page } = await world({
    inspectPackageConflicts: ({ id }, reply) => {
      waiting.push((ownerPath) => { reply({ type: "packageConflicts", commandId: id, conflicts: [{ source, kind: "tool", name: "x", ownerPath }] }); reply({ type: "ack", commandId: id }); });
      return "handled";
    },
  }, {}, ["plugins"]);
  await run(page, "plugins.refresh", {});
  const [first, second] = [page.client.command("plugins.inspectConflicts", {}), page.client.command("plugins.inspectConflicts", {})];
  await until("both were asked", () => waiting.length === 2);
  waiting[1]!("/new");
  await second;
  waiting[0]!("/old");
  await first;
  expect(state(page, "plugins").conflicts.map(({ ownerPath }) => ownerPath)).toEqual(["/new"]);
});

// parity: P09-114, P11-261
it("starts a Pickle that sets Gmail up, once it is there, and opens its card", async () => {
  const setup = { pages: [], instruction: "Set up Gmail." };
  const { host, page, sent } = await world({
    getGmailSetup: ({ id }, reply) => reply({ type: "pluginCatalogResult", commandId: id, result: { kind: "gmailSetup", setup } }),
    createEmptyPickleSession: ({ sessionId }, reply) => { host.add({ id: sessionId as string }); reply(host.snapshot(sessionId as string)); },
  }, { systemLanguages: () => ["en-US"] });  const { sessionId } = await run(page, "connectors.startGmailPickle", {});
  expect(sent("followUp")).toMatchObject([{ sessionId, text: "Set up Gmail." }]);
  expect(state(page, "ui").cardRequest).toMatchObject({ action: "open", sessionId });
  expect(sent("getGmailSetup")).toEqual([{ language: "en" }]);
});
