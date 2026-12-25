/** The Statistics, Vault and Dashboard pages on client-core's topics and answers. What the pages draw from their data is checked in web/ui. */
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const AT = "2026-12-01T00:00:00.000Z";
const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const DOCK = {
  entries: [{ kind: "session", id: "p1" }], canEdit: true, archived: { count: 0, version: 0 }, folders: { pinned: [], recent: [], frequent: [] }, canEditFolders: true,
  rows: { p1: { id: "p1", title: "Release notes", titleOrigin: "user", status: "waiting_for_input", createdAt: AT, updatedAt: AT, unread: false, pinned: false, pendingQuestion: true, backgroundWork: false, backgroundAttention: 0 } },
};
const record = { id: "p1", title: "Release notes", project: "picky", createdAt: AT, lastActivityAt: AT, followUpCount: 1, delegationCount: 0, reviewCount: 0, category: "create", changedFileCount: 7, artifactCount: 0, toolCallCount: 3, subagentCount: 0, activeDurationMs: 0, totalTokens: 0 };
const SNAPSHOT = { generatedAt: AT, records: [record], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false };
const login = (id: string, name: string, more: object = {}): object => ({ id, kind: "login", name, enabled: true, subject: "both", approval: "ask", notifySeconds: 5, createdAt: AT, updatedAt: AT, target: { hosts: ["example.com"], username: "me" }, ...more });

/** `answers`: what a command comes to, by its name. Any other is refused, as by a client-core without a Host. */
async function openPage(page: Page, hub: HubPageDriver, name: string, answers: Record<string, unknown> = {}): Promise<void> {
  await hub.open();
  await hub.settings();
  await page.evaluate(`globalThis.__answers = ${JSON.stringify(answers)}; __hub.source.answer = (name) => __answers[name] === undefined ? undefined : { ok: true, value: __answers[name] }`);
  await hub.set("dock", DOCK);
  await hub.set("connection", HOST);
  await page.evaluate(`__hub.host.navigator.send({ type: "show", page: "${name}" })`);
}
const text = (name: string): string => `(document.querySelector("#hub-page-${name}")?.textContent ?? "")`;
const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map(({ args }) => args)`);

export const checks: HubCheck[] = [
  // parity: P12-007
  ["statistics: one snapshot is read for the page and the dashboard", async (page, hub) => {
    await openPage(page, hub, "statistics", { "statistics.read": SNAPSHOT });
    await page.until("the statistics", `document.querySelector("#hub-page-statistics .st-footer")`);
    await page.evaluate(`__hub.host.navigator.send({ type: "show", page: "dashboard" })`);
    await page.until("the dashboard draws them", `document.querySelector("#hub-page-dashboard .hd-activity")`);
    same((await sent(page, "statistics.read")).length, 1);
  }],
  ["statistics: medals are the Host's, and a new one comes without a reload", async (page, hub) => {
    await openPage(page, hub, "statistics", { "statistics.read": SNAPSHOT });
    await page.until("the statistics", `document.querySelector("#hub-page-statistics .st-footer")`);
    await page.click("#hub-statistics-tab-badges");
    const medals = `[...document.querySelectorAll("#hub-page-statistics .st-panel [aria-label]")].filter((node) => node.getAttribute("aria-label").includes("Gold medal")).length`;
    same(await page.evaluate(medals), 0);
    await hub.set("hubActivity", { loaded: true, days: { voiceRequest: { "2026-12-01": 3 } }, earned: { "voice.3": Date.parse(AT) } });
    await page.until("one badge has its medal", `${medals} === 1`);
  }],
  // parity: P25-021, P21-154
  ["vault: the list is the Host's, and a refused change goes back with its reason", async (page, hub) => {
    await openPage(page, hub, "vault");
    await page.until("it waits for the list", `document.querySelector("#hub-page-vault .vt-waiting")`);
    await hub.set("vaultItems", { loaded: true, items: [login("a", "Shop")], grants: [] });
    await page.until("the item", `${text("vault")}.includes("Shop")`);
    await page.evaluate(`__hub.source.answer = (name) => name === "vaultItems.update" ? { ok: false, error: { code: "vaultWriteFailed", message: "raw", uncertain: false } } : undefined`);
    const toggle = `document.querySelector("#hub-page-vault .vt-list [role=switch]")`;
    await page.evaluate(`${toggle}.click()`);
    await page.until("the reason", `document.querySelector("#hub-page-vault .vt-failure")`);
    same(await page.evaluate(`${toggle}.getAttribute("aria-checked")`), "true");
    same(await sent(page, "vaultItems.update"), [{ itemId: "a", patch: { enabled: false } }]);
    ok(await page.evaluate(`!${text("vault")}.includes("raw")`), "the Host's own words are not shown");
  }],
  ["vault: an import goes on behind a hidden window, and its dialog tells the Host when it closes", async (page, hub) => {
    await openPage(page, hub, "vault", { "vaultImport.close": null });
    await hub.set("vaultItems", { loaded: true, items: [login("a", "Shop")], grants: [] });
    await page.until("the list", `document.querySelector("#hub-page-vault .vt-list")`);
    await page.evaluate(`[...document.querySelectorAll("#hub-page-vault .vt-toolbar-buttons button")].find((node) => node.textContent.includes("Import")).click()`);
    await page.until("the dialog", `document.querySelector("[role=dialog]")`);
    await hub.set("vaultImport", { kind: "writing", done: 12, total: 300 });
    await page.until("the progress", `document.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow") === "12"`);
    await page.evaluate("__hub.host.shell.isVisible.value = false");
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
    same(await page.evaluate("__hub.source.listeners.get('vaultImport')?.size"), 1);
    await page.evaluate("__hub.host.shell.isVisible.value = true; __hub.host.modals.dismiss()");
    await page.until("the Host is told", "__hub.source.sent.some(({ name }) => name === 'vaultImport.close')");
  }],
  ["dashboard: a waiting question is there at once, and other pages' topics as they come", async (page, hub) => {
    await openPage(page, hub, "dashboard", { "statistics.read": SNAPSHOT, "main.models": { models: [{}] } });
    await page.until("the question", `document.querySelector("#hub-attention-questions")?.textContent.includes("Release notes")`);
    await hub.set("connectors", { connectors: [{ id: "google", state: "needsReauth" }] });
    await page.until("the sign-in", `document.querySelector("#hub-attention-service\\\\.google")`);
    await hub.set("dock", { ...DOCK, rows: { p1: { ...DOCK.rows.p1, status: "running", pendingQuestion: false } } });
    await page.until("the question left", `!document.querySelector("#hub-attention-questions")`);
    ok(await page.evaluate(`document.querySelector("#hub-attention-service\\\\.google") !== null`), "the sign-in stays");
    same(await page.evaluate(`document.querySelector("#hub-page-dashboard .hd-setup")`), null);
  }],
  ["dashboard: the local service's trouble has its card, and stopping another Picky is asked first", async (page, hub) => {
    // parity: P19-012, P19-019, P19-020, P19-021
    await openPage(page, hub, "dashboard", { "host.stopOther": null, "host.showLogs": null });
    await hub.set("connection", { status: "hostMissing", sessions: "pending", everLoaded: false, host: null, service: { status: "failed", failure: { cause: "otherHostRunning", message: "raw", restartAttempts: 0, holder: { lifetime: "background", pid: 42 } } } });
    await page.until("the card", `document.querySelector("#hub-page-dashboard .hd-health[data-failed]")?.textContent.includes("PID 42")`);
    await page.evaluate(`document.querySelector("#hub-page-dashboard .hd-health-buttons button").click()`);
    await page.until("the question", `document.querySelector("[role=dialog] .hb-confirm")`);
    same(await sent(page, "host.stopOther"), []);
    await page.until("Return would decline", `document.activeElement?.textContent === "Cancel"`);
    await page.evaluate(`[...document.querySelectorAll("[role=dialog] .hb-confirm button")].at(-1).click()`);
    await page.until("it is stopped", "__hub.source.sent.some(({ name }) => name === 'host.stopOther')");
    await page.evaluate(`[...document.querySelectorAll("#hub-page-dashboard .hd-health-buttons button")].at(-1).click()`);
    await page.until("the logs are shown", "__hub.source.sent.some(({ name }) => name === 'host.showLogs')");
    await hub.set("connection", { status: "connected", sessions: "complete", everLoaded: true, host: null, service: { status: "running", pid: 1, port: 2 } });
    await page.until("the card left", `!document.querySelector("#hub-page-dashboard .hd-health")`);
  }],
];
