/** The main agent on client-core's topics: its name, the models of the settings, and its Tasks. What they draw is checked in web/ui. */
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const AT = "2026-12-01T00:00:00.000Z";
const MAIN = { loaded: true, messages: { older: 0, items: [{ id: "m", role: "user", text: "Rename the files", createdAt: AT }] }, activity: null, activityCard: { activities: [], phase: "live" }, busy: false, question: null, tasks: [], decisions: [], piSession: null };

const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map(({ args }) => args)`);
const answers = (page: Page, table: string): Promise<void> => page.evaluate(`{ const answers = ${table}; __hub.source.answer = (name) => answers[name]; }`);

async function show(page: Page, hub: HubPageDriver, name: string, table = "{}"): Promise<void> {
  await hub.open();
  await answers(page, table);
  await hub.set("connection", HOST);
  await hub.settings();
  await page.click(`#hub-nav-${name}`);
  await page.until("the page", `document.querySelector('#hub-page-${name}:not([data-hidden])')`);
}

export const checks: HubCheck[] = [
  ["main agent: a name shows only once it is saved, everywhere at once, and one given elsewhere arrives", async (page, hub) => {
    // parity: P23-105, P23-106
    await show(page, hub, "settings", "{ 'settings.change': { ok: false, error: { code: 'appSettingsWriteFailed', message: 'The disk is full.', uncertain: false } } }");
    const field = "document.querySelector('#hub-main-agent-name')";
    const save = "[...document.querySelectorAll('.hs-name-commit button')].find((node) => node.textContent.includes('Save'))";
    await page.until("the name", `${field}?.value === 'Picky'`);
    ok(await page.evaluate(`document.querySelector('.hs-name-commit').inert`), "the same name cannot be saved");
    await page.evaluate(`(() => { const input = ${field}; input.focus(); input.value = "Lumi"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.evaluate(`${save}.click()`);
    await page.until("why not", "document.querySelector('.hs-name').textContent.includes('The disk is full.')");
    await page.evaluate("__hub.host.navigator.send({ type: 'show', page: 'conversation' })");
    await hub.set("main", MAIN);
    const subtitle = "document.querySelector('.hv-head p')?.title";
    await page.until("the conversation", subtitle);
    same(await page.evaluate(subtitle), "Picky");
    await hub.settings({}, { "mainAgent.displayName": "Momo" });
    await page.until("the new name", `${subtitle} === 'Momo'`);
    // What was typed and refused is still the user's.
    same(await page.evaluate(`${field}.value`), "Lumi");
  }],
  ["main agent: the settings list the models and what each Task level uses by itself", async (page, hub) => {
    // parity: P23-092, P23-095, P23-132
    const level = (model: string): object => ({ provider: "p", model, thinking: "low" });
    await show(page, hub, "settings", JSON.stringify({
      "main.models": { ok: true, value: { models: [{ provider: "p", modelId: "opus", displayName: "Opus", pattern: "p/opus" }] } },
      "main.taskModels": { ok: true, value: { automatic: { fast: level("quick"), balanced: level("even"), powerful: level("strong") } } }, "settings.change": { ok: true, value: null },
    }));
    const fast = "document.querySelector('.hs-pair[aria-label=Fast]')";
    await page.until("the automatic choice names its model", `${fast}?.textContent.includes('p/quick')`);
    await page.evaluate(`${fast}.querySelector('button').click()`);
    const opus = "[...document.querySelectorAll('.hb-menu [role^=menuitem], .hb-menu [role=option]')].find((node) => node.textContent.includes('Opus'))";
    await page.until("the models", opus);
    await page.evaluate(`${opus}.click()`);
    await page.until("it was sent", "__hub.source.sent.some(({ name }) => name === 'settings.change')");
    same(await sent(page, "settings.change"), [{ changes: [{ path: ["mainAgent.taskModelPresets"], value: { fast: { model: { provider: "p", id: "opus" } } } }] }]);
  }],
  ["main agent: without a usable model the dashboard asks for an account, but not before the answer", async (page, hub) => {
    // parity: P23-094
    await show(page, hub, "dashboard");
    const asks = "/AI account/i.test(document.querySelector('#hub-page-dashboard').textContent)";
    await page.until("it asked for the models", "__hub.source.sent.some(({ name }) => name === 'main.models')");
    same(await page.evaluate(asks), false);
    await answers(page, "{ 'main.models': { ok: true, value: { models: [] } } }");
    await page.click("#hub-nav-settings");
    await page.click("#hub-nav-dashboard");
    await page.until("it says so", asks);
  }],
  ["main agent: a refused Task control says why in its block, and one that did not get there says so", async (page, hub) => {
    // parity: P23-115, P23-129
    await show(page, hub, "conversation", "{ 'main.controlTask': { ok: false, error: { code: 'taskNotRunning', message: 'It has already ended.', uncertain: false } } }");
    const task = { id: "t", revision: 1, title: "Rename", status: "running", cwd: "/w", readonly: false, instructions: ["x"], createdAt: AT, updatedAt: AT, canStop: true, canResume: false };
    await hub.set("main", { ...MAIN, tasks: [task] });
    const stop = "[...document.querySelectorAll('.hv-block button')].find((node) => node.textContent.includes('Stop'))";
    const reads = (words: string): Promise<void> => page.until(words, `document.querySelector('.hv-block .hb-inline-error')?.textContent.includes(${JSON.stringify(words)})`);
    await page.until("the Task", stop);
    await page.evaluate(`${stop}.click()`);
    await reads("It has already ended.");
    await answers(page, "{}");
    await page.evaluate(`${stop}.click()`);
    await reads("Could not send the command. Check that Picky is connected.");
    same(await sent(page, "main.controlTask"), [{ taskId: "t", action: "stop" }, { taskId: "t", action: "stop" }]);
    // Only the daemon changes the row.
    ok(await page.evaluate("document.querySelector('.hv-block em').textContent === 'Running'"), "it still runs");
  }],
];
