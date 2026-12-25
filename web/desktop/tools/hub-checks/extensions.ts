/** Plugins, Integrations, Memory and Remote access on client-core's topics (../../src/hub/pages/). What they draw is checked in web/ui. */
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { decidePlugins, type DecisionInput } from "@src/host/plugins/decisions";
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const REST = { hasPendingChanges: false, isReloading: false, error: null, finished: 0 };
const NPM = "npm:@ryan_nookpi/pi-extension-";
const plugins = (input: Partial<DecisionInput> = {}, more: object = {}) => ({ home: "/h", catalog: PLUGIN_CATALOG, states: decidePlugins(PLUGIN_CATALOG, { packages: {}, bundled: [], language: "en", ...input }), updates: null, conflicts: [], reload: REST, ...more });

async function show(page: Page, hub: HubPageDriver, name: string, answers = "{}"): Promise<void> {
  await hub.open();
  await page.evaluate(`{ const answers = ${answers}; __hub.source.answer = (name, args) => { const answer = answers[name]; const value = typeof answer === 'function' ? answer(args) : answer; return value === undefined ? undefined : value?.code ? { ok: false, error: { message: '', uncertain: false, ...value } } : { ok: true, value }; }; }`);
  await hub.settings({ remoteAccess: { enabled: true, entrance: "tailscale", cloudflareMode: "quick", cloudflareURL: "", port: 17_640, keepAwake: false, telegram: { enabled: false, notifyPickles: true, notifyWhileMacInUse: false }, notificationChannel: "both", trustedNetworkPairing: false, webVaultAlwaysAllow: false } });
  await hub.set("connection", HOST);
  await page.click(`#hub-nav-${name}`);
  await page.until("the page", `document.querySelector('#hub-page-${name}:not([data-hidden])')`);
}
const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map(({ args }) => args)`);
const text = (name: string): string => `document.querySelector('#hub-page-${name}').textContent`;

export const checks: HubCheck[] = [
  ["plugins: a card follows the Host's answers, and an install that failed half way says so", async (page, hub) => {
    // parity: P09-024, P09-032, P09-033
    await show(page, hub, "plugins", `{ "plugins.runPackage": { ok: false, message: "npm ERR!", isChanged: true }, "plugins.listResources": { resources: [] }, "plugins.projectFolders": { folders: [] }, "plugins.ensureSubagentSkills": { isChanged: false }, "plugins.refresh": null }`);
    await hub.set("plugins", plugins());
    const card = "document.querySelector('[data-plugin=clipboard]')";
    await page.until("the card", card);
    await page.evaluate(`[...${card}.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Install').click()`);
    await page.until("why", `${card}.textContent.includes(${JSON.stringify("The plugin files changed, but setup didn\u2019t finish. Try again.")})`);
    same(await sent(page, "plugins.runPackage"), [{ operation: "install", source: `${NPM}clipboard` }]);
    ok(!(await page.evaluate(`${text("plugins")}.includes("npm ERR!")`)), "npm's words stay in the log");
    ok(JSON.stringify((await sent(page, "plugins.setActivity")).at(-1)) === JSON.stringify({ busy: [], failed: ["clipboard"], succeeded: [] }), "the Host's rule hears of the failed card");
    await hub.set("plugins", plugins({ packages: { clipboard: { source: `${NPM}clipboard`, isPinned: false, version: "1.0.0" } } }, { reload: { ...REST, hasPendingChanges: true, error: { code: "timeout" } } }));
    await page.until("it is in the installed list", "document.querySelector('[id=\"installed-row:clipboard\"]')");
    await page.evaluate("document.querySelector('.hp-apply button').click()");
    same(await sent(page, "plugins.reload"), [{}]);
  }],
  ["integrations: the cards start from the last list, and a change elsewhere is read again", async (page, hub) => {
    // parity: P09-088, P09-099, P22-235
    await show(page, hub, "integrations", `{ "connectors.list": { connectors: [{ id: "notion", state: "connected", toolCount: 3 }] }, "connectors.connect": { code: "denied" }, "mcp.list": { servers: [], configErrors: [], proposals: [] } }`);
    await hub.set("connectors", { connectors: [{ id: "notion", state: "connected", toolCount: 3 }], changes: 0 });
    await hub.set("mcp", { proposals: [], changes: 0 });
    await page.until("Notion is connected", `${text("integrations")}.includes("Connected")`);
    same((await sent(page, "connectors.list")).length, 1);
    await hub.set("connectors", { connectors: [{ id: "notion", state: "connected" }], changes: 1 });
    await hub.set("mcp", { proposals: [], changes: 1 });
    await page.until("both were read again", "['connectors.list', 'mcp.list'].every((wanted) => __hub.source.sent.filter(({ name }) => name === wanted).length === 2)");
    await hub.set("githubConnector", { connector: { revision: 1, state: "signingIn", watching: true, loginSession: { purpose: "login", code: "ABCD-1234", url: "https://github.com/login/device", expiresAt: new Date(Date.now() + 600_000).toISOString() } } });
    await page.until("GitHub's code", `${text("integrations")}.includes("ABCD-1234")`);
  }],
  ["integrations: a style another window asked to edit opens in its editor once, when the page and the styles are there", async (page, hub) => {
    // parity: P22-181
    await hub.open();
    await hub.set("connection", HOST);
    const style = (id: string, name: string, more = {}): object => ({ id, name, instruction: `Text of ${name}.`, isDefault: false, edited: false, ...more });
    const ask = (id: string): Promise<void> => page.evaluate(`__hub.openHub(__hub.host, { kind: "hub", page: "integrations", itemId: ${JSON.stringify(id)} })`);
    const editor = "[...document.querySelectorAll('.hb-dialog :is(input:not([type]), input[type=text], textarea)')].map((node) => node.value)";
    await ask("mine");
    await page.until("the page", "document.querySelector('#hub-page-integrations:not([data-hidden])')");
    same(await page.evaluate("document.querySelector('.hb-dialog')"), null);
    await hub.set("githubConnector", { connector: { revision: 1, state: "connected", watching: true, login: "me" } });
    const known = (styles: object[]): Promise<void> => hub.set("github", { sessions: {}, styles });
    await known([style("ask", "Ask", { builtIn: "ask", isDefault: true }), style("mine", "Terse")]);
    await page.until("its editor", "document.querySelector('.hb-dialog')");
    same(await page.evaluate(editor), ["Terse", "Text of Terse."]);
    await page.until("it has the keyboard", "document.querySelector('.hb-dialog').contains(document.activeElement)");
    await page.key("Escape");
    await page.until("closed", "!document.querySelector('.hb-dialog')");
    await page.click("#hub-nav-memory");
    await page.click("#hub-nav-integrations");
    await known([style("ask", "Ask", { builtIn: "ask", isDefault: true }), style("mine", "Terser")]);
    await page.until("the new name is listed", `${text("integrations")}.includes("Terser")`);
    same(await page.evaluate("document.querySelector('.hb-dialog')"), null);
    await ask("deleted");
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 1_000))");
    same(await page.evaluate("document.querySelector('.hb-dialog')"), null);
    await ask("mine");
    await page.until("asked again, it opens again", "document.querySelector('.hb-dialog')");
    same(await page.evaluate(editor), ["Terser", "Text of Terser."]);
  }],
  ["memory: the list and the cleanup come from the Host, and its own cleanup reads the list again", async (page, hub) => {
    // parity: P09-203
    const cleanup = { available: true, enabled: true, running: null, lastRun: null, proposal: null, undo: null, pendingCompactions: 0, paused: false, lastUndo: null, rules: [] };
    await show(page, hub, "memory", `{ "memory.list": { baseDir: "/h/memory", projects: [], readErrors: [], entries: [{ memoryId: "m", scope: "user", projectId: null, topic: "general", title: "Reply in Korean", content: "Always.", tier: "note" }] }, "memory.cleanup.read": null }`);
    await hub.set("memory", { home: "/h", cleanup });
    await page.until("the memory", `${text("memory")}.includes("Reply in Korean")`);
    const before = (await sent(page, "memory.list")).length;
    await hub.set("memory", { home: "/h", cleanup: { ...cleanup, running: { startedAt: "2026-11-09T09:00:00.000Z", sessionCount: 2 } } });
    await hub.set("memory", { home: "/h", cleanup: { ...cleanup, undo: { backupId: "b", appliedAt: "2026-11-09T09:01:00.000Z", changeCount: 1, source: "auto" } } });
    await page.until("the list was read again", `__hub.source.sent.filter(({ name }) => name === 'memory.list').length > ${before}`);
  }],
  ["remote access: the pairing sheet answers the request the user saw, and a lock marks the sidebar", async (page, hub) => {
    // parity: P24-071, P24-080, P24-088
    const access = {
      isRunByBackgroundHost: false, gateway: { kind: "running", port: 17_640 }, isHubConnected: true, publicUrl: "https://pc.tail.ts.net", localUrl: "http://127.0.0.1:17640", isOpeningBrowser: false,
      tailscale: { setup: "connected", name: "pc.tail.ts.net", isServing: true, isBusy: false, canOpenApp: true }, quickTunnel: { state: { kind: "stopped" }, isRechecking: false, addressChanged: false },
      devices: [], releaseUnsaved: false, isReleasing: false, pairing: { kind: "idle" }, telegram: { hasToken: false, isRequestingLink: false, isApproving: false },
    };
    await show(page, hub, "remote", `{ "remote.pairing.start": null, "remote.pairing.decide": null, "remote.pairing.close": null, "remote.recheckTools": null, "remote.activity.reload": null }`);
    await page.until("without a Host that runs it there is a notice", "document.querySelector('#hub-page-remote .hb-notice') && !document.querySelector('#hub-remote-pair')");
    await hub.set("remote", { access });
    await page.until("it can pair", "document.querySelector('#hub-remote-pair')?.disabled === false");
    await page.evaluate("document.querySelector('#hub-remote-pair').click()");
    await hub.set("remote", { access: { ...access, pairing: { kind: "approval", request: { requestId: "r2", deviceName: "Phone", browser: "Safari", ip: "100.1.2.3", ingress: "tailscale", confirmCode: "42", expiresAt: Date.now() + 60_000, isContested: false } } } });
    await page.until("the question", "document.querySelector('.hb-dialog')?.textContent.includes('42')");
    await page.evaluate("[...document.querySelectorAll('.hb-dialog .hr-sheet-buttons button')].at(-1).click()");
    same(await sent(page, "remote.pairing.decide"), [{ requestId: "r2", approve: true }]);
    await hub.set("remote", { access: { ...access, lock: { isLocked: true, isUnreadable: false, isUnsaved: false } } });
    await page.until("the lock", "document.querySelector('#hub-nav-remote .hb-nav-lock')");
  }],
];
