/**
 * The Plugins, Integrations and Memory pages on a Host that lives in the page. Without `state` they show what the Mac's render gallery
 * shows (PickyTests/PickyHubRenderGalleryTests.swift); `state=full` has something in every list, for the checks; `bundled`,
 * `recommend` and `ready` are the gallery's other Plugins pictures.
 */
import { signal } from "@preact/signals";
import { createConnectors, type ConnectorsPort } from "../../src/hub/integrations/model/connector-store";
import type { ConnectorStatus } from "../../src/hub/integrations/model/connectors";
import type { GithubUpdate } from "../../src/hub/integrations/model/github-card";
import { createGithub, type GithubPort } from "../../src/hub/integrations/model/github-store";
import type { ResponseStyle } from "../../src/hub/integrations/model/github-styles";
import type { McpProposal, McpServer } from "../../src/hub/integrations/model/mcp";
import { createMcp, type McpPort } from "../../src/hub/integrations/model/mcp-store";
import type { CleanupChange, CleanupState } from "../../src/hub/memory/model/cleanup";
import type { MemoryEntry, MemorySnapshot } from "../../src/hub/memory/model/presentation";
import { createMemory, type CleanupAnswer, type MemoryPort } from "../../src/hub/memory/model/store";
import type { PluginCatalog } from "../../src/hub/plugins/model/catalog";
import type { PluginReloader, ReloadState } from "../../src/hub/plugins/model/reload";
import { createPlugins } from "../../src/hub/plugins/model/store";
import type { SubagentsState } from "../../src/hub/plugins/model/subagents";
import type { PluginResource, PluginsPort } from "../../src/hub/plugins/model/types";
import type { Failure } from "../../src/hub/plugins/shared/result";
import { addStrings, currentLocale } from "../../src/i18n";
import { gmailSetup } from "@src/host/plugins/gmail-setup";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { recorded } from "./fixture";
import { createPluginHost } from "./plugin-host";

const query = new URLSearchParams(location.search);
const scene = query.get("state") ?? "gallery";
const isFull = scene === "full";
const HOME = "/Users/gallery";
const AGENT = `${HOME}/.pi/agent`;
export const never = new Promise<never>(() => undefined);

/** What the next requests come to: `failures["plugins.runPackage"]`, and `held` keeps them waiting until `release()`. */
export const failures: Record<string, Failure & { changed?: boolean }> = {};
let waiting: (() => void)[] = [];
export const hold = { isOn: false, release: () => { hold.isOn = false; waiting.forEach((go) => go()); waiting = []; } };
async function answer<Value>(name: string, make: () => Value): Promise<any> {
  if (hold.isOn) await new Promise<void>((go) => waiting.push(go));
  const failure = failures[name];
  return failure ? { ok: false, failure, changed: failure.changed } : { ok: true, value: make() };
}
const done = (name: string, run: () => void = () => undefined): Promise<any> => answer(name, run);

// MARK: Plugins

/** Not in the catalog any more, but in the Mac's gallery. */
const DIFF_REVIEW: PluginCatalog["plugins"][number] = { id: "diff-review", kind: "extension", provider: "@ryan_nookpi", source: "npm:@ryan_nookpi/pi-extension-diff-review", command: "/diff-review", category: "development", icon: "arrow.left.arrow.right.square", title: "gallery.diffReview.title", description: "gallery.diffReview.description", useCases: ["gallery.diffReview.use1", "gallery.diffReview.use2"] };
addStrings({
  "gallery.diffReview.title": { ko: "Diff \ub9ac\ubdf0", en: "Diff review" },
  "gallery.diffReview.description": { ko: "\ubc14\ub010 \ucf54\ub4dc\ub97c \ub9ac\ubdf0 \ucc3d\uc5d0\uc11c \ud55c\ub208\uc5d0 \ubcf4\uace0, \uc904\ub9c8\ub2e4 \ub0a8\uae34 \ucf54\uba58\ud2b8\ub97c \uadf8\ub300\ub85c \uc218\uc815 \uc694\uccad\uc73c\ub85c \ubcf4\ub0bc \uc218 \uc788\uc5b4\uc694.", en: "See your code changes in one review window and send line comments straight back as change requests." },
  "gallery.diffReview.use1": { ko: "PR\uc744 \uc5f4\uae30 \uc804\uc5d0 \ubcc0\uacbd \ub0b4\uc6a9\uc744 \ube60\ub974\uac8c \ud655\uc778\ud560 \ub54c", en: "Checking a change set quickly before opening a PR" },
  "gallery.diffReview.use2": { ko: "\uc5ec\ub7ec \ud30c\uc77c\uc758 \uc218\uc815 \ubc94\uc704\ub97c \ud55c\ubc88\uc5d0 \ube44\uad50\ud560 \ub54c", en: "Comparing the scope of edits across several files at once" },
});

const resource = (part: Partial<PluginResource> & Pick<PluginResource, "id" | "name" | "path">): PluginResource => ({ kind: "extension", origin: "local", scope: "user", source: "auto", enabled: true, skills: [], tools: [], commands: [], events: [], removal: "none", ...part });
const packaged = (name: string, part: Partial<PluginResource>): PluginResource => resource({ id: `package:npm:${name}`, origin: "package", source: `npm:${name}`, name, packageName: name, path: `${AGENT}/npm/node_modules/${name}`, removal: "package", ...part });
const folder = (kind: "extension" | "skill", name: string, part: Partial<PluginResource> = {}): PluginResource => { const base = `${AGENT}/${kind}s`; return resource({ id: `local:${base}/${name}`, kind, name, path: `${base}/${name}`, baseDir: base, removal: "trash", trashPath: `${base}/${name}`, ...(kind === "skill" ? { skills: [name] } : {}), ...part }); };

const usesGalleryCatalog = !isFull && scene !== "recommend" && scene !== "ready";
const NPM = "npm:@ryan_nookpi/pi-";
export const pluginHost = createPluginHost({
  packages: isFull ? [`${NPM}extension-diff-review`, `${NPM}extension-cron`, `${NPM}extension-generative-ui`, "npm:@acme/pi-extension-open-pr"] : scene === "recommend" || scene === "ready" ? [`${NPM}extension-generative-ui`, ...(scene === "ready" ? [`${NPM}skill-excalidraw`] : [])] : [`${NPM}extension-diff-review`],
  versions: { [`${NPM}extension-diff-review`]: "1.2.3" },
  bundled: isFull ? [
    { name: "picky-handoff", kind: "extension", state: "outdated" }, { name: "picky-cli", kind: "skill", state: "outdated", modifiedSkill: { fingerprint: "v1" } },
    { name: "picky-pdf", kind: "skill", state: "notInstalled" }, { name: "picky-auto-delivery", kind: "feature", state: "installed" },
  ] : scene === "bundled" ? [{ name: "picky-handoff", kind: "extension", state: "outdated" }, { name: "picky-cli", kind: "skill", state: "notInstalled" }] : [],
  language: currentLocale(),
}, isFull || usesGalleryCatalog ? { ...PLUGIN_CATALOG, plugins: [...PLUGIN_CATALOG.plugins.filter(({ bundled }) => bundled), DIFF_REVIEW, ...PLUGIN_CATALOG.plugins.filter(({ id, bundled }) => !bundled && (isFull || id === "delayed-action" || id === "cron"))] } : PLUGIN_CATALOG);
const UPDATES = { sources: isFull ? ["npm:@acme/pi-extension-open-pr"] : [], latestVersions: { "npm:@acme/pi-extension-open-pr": "0.3.0" } as Record<string, string> };

export const plugins = {
  resources: [
    packaged("@ryan_nookpi/pi-extension-diff-review", { version: "1.2.3", commands: ["diff-review"] }),
    packaged("@acme/pi-extension-open-pr", { version: "0.2.4", description: "Open the current branch pull request in your browser.", commands: ["open-pr"] }),
    folder("extension", "notify", { commands: ["notify", "notify-off"] }), folder("extension", "slack-status", { loadError: "Cannot find module '@slack/web-api'" }),
    ...(isFull ? [packaged("@ryan_nookpi/pi-extension-cron", {}), folder("skill", "self-healing"), folder("skill", "stress-interview"), folder("skill", "release-notes", { description: "Writes release notes." }), folder("skill", "picky-cli")] : []),
  ],
  folders: isFull ? [`${HOME}/shop`, `${HOME}/site`] : [],
  folderResources: { [`${HOME}/shop`]: [resource({ id: "p1", kind: "skill", scope: "project", name: "deploy", path: `${HOME}/shop/.agents/skills/deploy`, baseDir: `${HOME}/shop/.agents/skills`, skills: ["deploy"], description: "Deploys the shop." }), resource({ id: "p2", scope: "project", name: "lint-hook", path: `${HOME}/shop/.pi/extensions/lint-hook`, baseDir: `${HOME}/shop/.pi/extensions` })] } as Record<string, PluginResource[]>,
  subagents: (isFull ? {
    enabled: true, deletedBuiltins: [{ name: "challenger", description: "Argues.", usedBySkills: ["stress-interview"] }],
    roles: [
      { name: "worker", description: "Implements.", tier: "balanced", prompt: "You implement.", builtin: true, modified: true, usedBySkills: ["self-healing"] }, { name: "searcher", description: "Searches.", tier: "fast", prompt: "You search.", builtin: true, modified: false, usedBySkills: [] },
      { name: "security-auditor", description: "Audits changes.", tier: "powerful", prompt: "You audit.", builtin: false, modified: false, usedBySkills: [] },
    ],
  } : undefined) as SubagentsState | undefined,
};

const identity = (source: string): string => source.replace(/(?<=.)@[^@/]*$/, "");
const reload = signal<ReloadState>({ hasPendingChanges: false, isReloading: false, error: null, finished: 0 });
/** client-core applies each change by itself; it fails when `failures["plugins.reload"]` says so. */
const applied = (): void => {
  const failure = failures["plugins.reload"];
  reload.value = failure ? { ...reload.peek(), hasPendingChanges: true, error: { code: "refused", message: "detail" in failure ? failure.detail : "gone" } } : { hasPendingChanges: false, isReloading: false, error: null, finished: reload.peek().finished + 1 };
};
export const reloader: PluginReloader = { state: reload, reload: applied };
const setBundled = (name: string, state: "installed" | "notInstalled"): void => pluginHost.change({ bundled: pluginHost.disk().bundled.map((row) => (row.name === name ? { name, kind: row.kind, state } : row)) });
const roles = (change: (state: SubagentsState) => SubagentsState) => async (): Promise<any> => answer("plugins.subagents", () => (plugins.subagents = change(plugins.subagents!)));

const pluginsPort: Omit<PluginsPort, "host"> = {
  refresh: async () => { pluginHost.change({}); return { ok: true, value: undefined }; }, setActivity: (activity) => pluginHost.change({ activity }), ensureSubagentSkills: async () => false,
  runPackage: (operation, source) => answer("plugins.runPackage", () => {
    const { packages, updates } = pluginHost.disk();
    const others = packages.filter((entry) => identity(entry) !== identity(source));
    if (operation === "remove") { pluginHost.change({ packages: others }); plugins.resources = plugins.resources.filter((item) => identity(item.source) !== identity(source)); }
    if (operation === "install") pluginHost.change({ packages: [...others, source] });
    if (operation === "update") { if (updates) pluginHost.change({ updates: { ...updates, sources: updates.sources.filter((other) => other !== source) } }); plugins.resources = plugins.resources.map((item) => (item.source === source ? { ...item, version: UPDATES.latestVersions[source] } : item)); }
    applied();
  }),
  // The gallery's Mac never got an answer; its bundled pictures are from after one.
  checkUpdates: () => (isFull || scene === "bundled" ? answer("plugins.checkUpdates", () => pluginHost.change({ updates: UPDATES })) : never), inspectConflicts: () => done("plugins.inspectConflicts"),
  installBundled: (name) => done("plugins.installBundled", () => { setBundled(name, "installed"); applied(); }), removeBundled: (name) => done("plugins.removeBundled", () => { setBundled(name, "notInstalled"); applied(); }),
  setFeature: (setting, isOn) => done("plugins.setFeature", () => setBundled(PLUGIN_CATALOG.plugins.find((plugin) => plugin.setting === setting)!.id, isOn ? "installed" : "notInstalled")),
  compareSkill: async () => ({
    canOpen: true,
    changes: [{ path: "SKILL.md", lines: [{ mark: "gap", text: "" }, { mark: "same", text: "Three" }, { mark: "same", text: "Four" }, { mark: "removed", text: "My own five" }, { mark: "added", text: "Five" }, { mark: "same", text: "Six" }, { mark: "same", text: "" }] }, { path: "notes.bin" }],
  }), openSkill: async () => !failures["plugins.openSkill"],
  listResources: (path) => answer("plugins.listResources", () => ({ agentDir: AGENT, resources: plugins.resources, ...(path ? { folder: { path, resources: plugins.folderResources[path] ?? [] } } : {}) })),
  setResourceEnabled: (_, id, enabled) => done("plugins.setResourceEnabled", () => { plugins.resources = plugins.resources.map((item) => (item.id === id ? { ...item, enabled } : item)); applied(); }),
  isFolder: async () => true, moveToTrash: (path) => done("plugins.moveToTrash", () => { plugins.resources = plugins.resources.filter(({ trashPath }) => trashPath !== path); applied(); }),
  projectFolders: async () => plugins.folders, open: () => undefined, reveal: () => undefined, keepRecommendation: (id) => pluginHost.change({ kept: [...pluginHost.disk().kept, id] }),
  subagents: {
    load: async () => (plugins.subagents ? { ok: true, value: plugins.subagents } : never), setEnabled: async (enabled) => { const result = await roles((state) => ({ ...state, enabled }))(); if (result.ok) applied(); return result; },
    save: ({ name, originalName, description = "", tier, prompt }) => roles((state) => { const old = state.roles.find((role) => role.name === (originalName ?? name)); const next = { name, description: old?.builtin ? old.description : description, tier, prompt, builtin: old?.builtin ?? false, modified: old?.builtin ?? false, usedBySkills: old?.usedBySkills ?? [] }; return { ...state, roles: old ? state.roles.map((role) => (role === old ? next : role)) : [...state.roles, next] }; })(),
    remove: (name) => roles((state) => { const role = state.roles.find((other) => other.name === name)!; return { ...state, roles: state.roles.filter((other) => other !== role), deletedBuiltins: role.builtin ? [...state.deletedBuiltins, role] : state.deletedBuiltins }; })(),
    restore: (name) => roles((state) => { const back = state.deletedBuiltins.find((role) => role.name === name); return { ...state, deletedBuiltins: state.deletedBuiltins.filter((role) => role !== back), roles: back ? [...state.roles, { ...back, tier: "powerful", prompt: "You argue.", builtin: true, modified: false }] : state.roles.map((role) => (role.name === name ? { ...role, modified: false } : role)) }; })(),
  },
};
export const pluginsModel = createPlugins({ ...recorded(pluginsPort, "plugins."), host: pluginHost.host }, reloader, isFull ? { home: HOME } : {});

// MARK: Integrations

const server = (name: string, part: Partial<McpServer>): McpServer => ({ name, pickyScope: "all", enabled: true, exposure: "codemode", transport: "", state: "connected", tools: [], usesOAuth: false, ...part });
export const integrations = {
  connectors: (isFull ? [{ id: "notion", state: "connected", toolCount: 14 }, { id: "google", state: "partial", account: "me@example.com", grantedServices: ["calendar"], requestedServices: ["calendar", "docs"] }, { id: "gmail", state: "disconnected" }] : [{ id: "notion", state: "disconnected" }, { id: "google", state: "needsReauth" }, { id: "gmail", state: "disconnected" }]) as ConnectorStatus[],
  servers: [
    server("notion", { transport: "https://mcp.notion.com/mcp", tools: ["notion-search"], usesOAuth: true }), server("github", { transport: "https://api.githubcopilot.com/mcp/", tools: ["search_code", "get_issue"], usesOAuth: true, configJson: JSON.stringify({ url: "https://api.githubcopilot.com/mcp/", headers: { "X-Mode": "read" } }) }),
    server("linear", { pickyScope: "main", state: "needs-auth", transport: "https://mcp.linear.app/mcp", usesOAuth: true }),
    server("sentry", { state: "failed", error: "spawn npx ENOENT", transport: "npx -y @sentry/mcp@1.2.0", configJson: JSON.stringify({ command: "npx", args: ["-y", "@sentry/mcp@1.2.0"], env: { SENTRY_TOKEN: "\u2022".repeat(8), REGION: "eu" }, timeout: 5 }) }),
  ],
  proposals: [] as McpProposal[], configErrors: [] as string[],
  /** What an applied proposal comes to. */
  applied: { needsSignIn: false, toolCount: 2 },
};
const listing = (): any => ({ configPath: `${AGENT}/mcp.json`, servers: integrations.servers, configErrors: integrations.configErrors, proposals: integrations.proposals });
const changeServer = (name: string, part: Partial<McpServer>): void => { integrations.servers = integrations.servers.map((item) => (item.name === name ? { ...item, ...part } : item)); };
const announce = (): void => void setTimeout(() => mcpModel.changed(), 0);

const connectorsPort: ConnectorsPort = {
  list: () => (isFull ? answer("connectors.list", () => integrations.connectors) : never), connect: () => done("connectors.connect"), cancel: () => { failures["connectors.connect"] = { kind: "rejected", code: "cancelled", detail: "" }; hold.release(); }, disconnect: () => done("connectors.disconnect"),
  setGmailClient: () => answer("connectors.setGmailClient", () => ({ project: "picky-gmail" })), confirmGmail: () => done("connectors.confirmGmail"), listMcpServers: () => answer("connectors.listMcpServers", () => integrations.servers),
  gmailSetup: async () => gmailSetup("en"), startGmailPickle: async () => "pickle-1", isPickleWorking: () => true, openPickle: () => undefined, openUrl: () => undefined,
};
export const connectorsModel = createConnectors(recorded(connectorsPort, "connectors."), isFull ? [] : integrations.connectors);

const styles: ResponseStyle[] = [{ id: "ask", name: "Ask first", instruction: "Tell me what you would do.\nThen wait.", builtIn: "ask", isDefault: true, edited: true }, { id: "act", name: "Handle it", instruction: "Fix it and push.", builtIn: "act", isDefault: false }, { id: "own", name: "Weekend", instruction: "Only collect.", isDefault: false }];
let revision = 1;
const giveStyles = (change: (list: ResponseStyle[]) => ResponseStyle[]) => (): void => { githubModel.receiveStyles({ revision: ++revision, styles: change([...githubModel.state.peek().styles]) }); };
const githubPort: GithubPort = {
  refresh: () => done("github.refresh"), install: () => done("github.install"), cancelInstall: () => done("github.cancelInstall"), login: () => done("github.login"), cancelLogin: () => done("github.cancelLogin"), addScopes: () => done("github.addScopes"),
  setWatching: (watching) => done("github.setWatching", () => githubModel.receive({ ...githubModel.state.peek().update!, revision: ++revision, watching })),
  saveStyle: ({ id, name, instruction, makeDefault }) => done("github.saveStyle", giveStyles((list) => { const next = id ? list.map((style) => (style.id === id ? { ...style, name, instruction } : style)) : [...list, { id: "new", name, instruction, isDefault: false }]; return makeDefault ? next.map((style) => ({ ...style, isDefault: style.id === (id ?? "new") })) : next; })),
  deleteStyle: (id) => done("github.deleteStyle", giveStyles((list) => list.filter((style) => style.id !== id))), resetStyle: (id) => done("github.resetStyle", giveStyles((list) => list.map((style) => (style.id === id ? { ...style, name: "Ask", instruction: "Shipped text.", edited: undefined } : style)))),
  previewStyle: () => answer("github.previewStyle", () => ({ context: "New activity on example/repo #12", isExample: true })), copy: () => undefined, openUrl: () => undefined,
};
export const githubModel = createGithub(recorded(githubPort, "github."));
export const giveGithub = (part: Partial<GithubUpdate>): void => githubModel.receive({ state: "connected", watching: true, ...part, revision: ++revision } as GithubUpdate);
if (isFull) {
  giveGithub({ login: "octocat", tool: { source: "homebrew", version: "2.99.0" } });
  githubModel.receiveStyles({ revision: 1, styles });
}

const mcpPort: McpPort = {
  list: () => (isFull ? answer("mcp.list", listing) : never), add: ({ name, configJson }) => done("mcp.add", () => { integrations.servers = [...integrations.servers, server(name, { configJson, transport: "npx added" })]; announce(); }), update: (name, change) => done("mcp.update", () => { changeServer(name, change as Partial<McpServer>); announce(); }),
  remove: (name) => done("mcp.remove", () => { integrations.servers = integrations.servers.filter((item) => item.name !== name); announce(); }), signIn: (name) => done("mcp.signIn", () => changeServer(name, { state: "connected", tools: ["one", "two"] })), cancelSignIn: () => { failures["mcp.signIn"] = { kind: "rejected", code: "cancelled", detail: "" }; hold.release(); }, signOut: (name) => done("mcp.signOut", () => changeServer(name, { state: "needs-auth", tools: [] })),
  apply: (id) => answer("mcp.apply", () => { const { name, configJson } = integrations.proposals.find((proposal) => proposal.id === id)!; integrations.servers = [...integrations.servers.filter((item) => item.name !== name), server(name, { configJson, tools: ["alpha", "beta"] })]; integrations.proposals = []; mcpModel.receiveProposals([]); announce(); return { name, ...integrations.applied }; }),
  dismiss: (id) => done("mcp.dismiss", () => { integrations.proposals = integrations.proposals.filter((proposal) => proposal.id !== id); mcpModel.receiveProposals(integrations.proposals); }), ask: async () => { const failure = failures["mcp.ask"]; if (failure && "detail" in failure) throw new Error(failure.detail); }, openFile: () => undefined,
};
export const mcpModel = createMcp(recorded(mcpPort, "mcp."));
export const propose = (part: Partial<McpProposal> & Pick<McpProposal, "name" | "configJson">): void => {
  integrations.proposals = [...integrations.proposals, { id: `proposal-${integrations.proposals.length}-${Date.now()}`, kind: "add", secrets: [], summary: "", createdAt: new Date().toISOString(), ...part }];
  mcpModel.receiveProposals(integrations.proposals);
};

export const pageActions = recorded({ useExample: (_text: string) => undefined, chooseClientFile: async () => ({ size: 12, text: async () => "{\"installed\":{}}" }) }, "integrations.");

// MARK: Memory

const memory = (memoryId: string, part: Partial<MemoryEntry>): MemoryEntry => ({ memoryId, scope: "user", projectId: null, topic: "general", title: memoryId, content: "", tier: "profile", ...part });
export const memories = {
  snapshot: {
    baseDir: `${AGENT}/memory`, readErrors: [], projects: [{ projectId: "shop", displayName: "shop" }],
    entries: [
      memory("gallery-1", { title: "Reply in Korean", content: "English terms are fine inside Korean sentences.", locks: { move: true, edit: false, delete: true }, usage: { savedAt: "2026-11-01T09:00:00.000Z", savedAtApprox: false, lastRecalledAt: "2026-11-09T09:00:00.000Z", recallCount: 3, trackedSince: null, lastIndexedAt: null, indexedSessionCount: 0, indexedSinceUseCount: 0, usedAfterIndexCount: 0, keptAt: null } }),
      memory("gallery-2", { scope: "project", projectId: "shop", title: "Run the report after pricing changes", content: "pricing.py feeds the weekly report.", tier: "log" }), memory("gallery-3", { title: "Use short commit titles", content: "Under 72 characters.", tier: "note", topic: "git" }),
    ],
  } as MemorySnapshot,
  cleanup: { available: true, enabled: true, running: null, lastRun: null, proposal: null, undo: null, pendingCompactions: 3, paused: false, lastUndo: null, rules: [] } as CleanupState,
};
export const changeCleanup = (part: Partial<CleanupState>): void => { memories.cleanup = { ...memories.cleanup, ...part }; memoryModel.receiveCleanup(memories.cleanup); };
export const suggestion = (id: string, part: Partial<CleanupChange>): CleanupChange => ({ id, kind: "delete", principle: "stale", title: id, reason: "Old.", evidence: "", removes: [memories.snapshot.entries[0]!], adds: [], stale: false, ...part });

const cleanup = (name: string, run: () => void = () => undefined): CleanupAnswer => answer(`memory.${name}`, () => { run(); return memories.cleanup; }) as CleanupAnswer;
const setCleanup = (part: Partial<CleanupState>) => (): void => { memories.cleanup = { ...memories.cleanup, ...part }; };
const memoryPort: MemoryPort = {
  list: () => (isFull ? answer("memory.list", () => memories.snapshot) : never),
  save: (draft, id) => done("memory.save", () => { const entry = memory(id ?? "added", { ...draft }); memories.snapshot = { ...memories.snapshot, entries: id ? memories.snapshot.entries.map((other) => (other.memoryId === id ? entry : other)) : [...memories.snapshot.entries, entry] }; }),
  remove: (id) => done("memory.remove", () => { memories.snapshot = { ...memories.snapshot, entries: memories.snapshot.entries.filter(({ memoryId }) => memoryId !== id) }; }),
  setLocks: (id, locks) => done("memory.setLocks", () => { memories.snapshot = { ...memories.snapshot, entries: memories.snapshot.entries.map((entry) => (entry.memoryId === id ? { ...entry, locks } : entry)) }; }),
  cleanup: {
    read: () => (isFull ? cleanup("read") : never), setEnabled: (enabled) => cleanup("setEnabled", setCleanup({ enabled })), run: () => cleanup("run", setCleanup({ running: { startedAt: new Date().toISOString(), sessionCount: 2 } })), cancel: () => cleanup("cancel", setCleanup({ running: null })),
    apply: (_, changes) => cleanup("apply", () => setCleanup({ proposal: null, undo: { backupId: "b1", appliedAt: "2026-11-09T09:00:00.000Z", changeCount: 1, source: "review", changes: memories.cleanup.proposal?.changes.filter(({ id }) => changes.includes(id)) } })()), discard: () => cleanup("discard", setCleanup({ proposal: null })),
    undo: () => cleanup("undo", setCleanup({ undo: null, lastUndo: { at: "2026-11-10T09:00:00.000Z", restored: 1, skipped: 0 } })), addRule: (rule, origin) => cleanup("addRule", () => setCleanup({ rules: [...memories.cleanup.rules, { id: `r${memories.cleanup.rules.length}`, text: rule, createdAt: "2026-11-09T09:00:00.000Z", origin: origin ?? null }] })()),
    updateRule: (id, rule) => cleanup("updateRule", () => setCleanup({ rules: memories.cleanup.rules.map((other) => (other.id === id ? { ...other, text: rule } : other)) })()), removeRule: (id) => cleanup("removeRule", () => setCleanup({ rules: memories.cleanup.rules.filter((other) => other.id !== id) })()),
  },
};
export const memoryModel = createMemory(recorded(memoryPort, "memory."), { home: HOME });
