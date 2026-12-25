#!/usr/bin/env tsx
/** The composer's lists, menus and chips in a real browser. `pnpm --dir web/desktop run check:composer [name part ...]`. */
import { agent, answers, change, compose, has, items, open, pause, press, sent, site, text, user } from "./card-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

const TALK = items(user("Go"), agent("Done"));
const accepted = "{ ok: true, value: null }";
const refused = (message: string, code = "failed"): string => `{ ok: false, error: { code: '${code}', message: '${message}', uncertain: false } }`;
const model = (modelId: string, provider = "mock"): object => ({ provider, modelId, displayName: `Model ${modelId.toUpperCase()}`, pattern: `${provider}/${modelId}` });
const options = (more: object = {}): object => ({ models: ["a", "b", "c"].map((id) => model(id)), allModels: ["a", "b", "c", "d"].map((id) => model(id)), thinkingLevels: ["low", "high"], currentModel: { provider: "mock", modelId: "b" }, globalScope: { mode: "exact", patterns: ["mock/a", "mock/b", "mock/c"], editable: true, revision: "r1" }, ...more });
const loads = (value: object): string => `() => ({ ok: true, value: ${JSON.stringify(value)} })`;
const setDock = (page: Page, topic: string, state: object): Promise<void> => page.evaluate(`__picky.source.set(${JSON.stringify(topic)}, ${JSON.stringify(state)})`);
const paste = (page: Page, words: string): Promise<boolean> => page.evaluate(`(() => { const data = new DataTransfer(); data.setData("text/plain", ${JSON.stringify(words)}); return document.querySelector(".composer-editor").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); })()`);
const enter = (page: Page): Promise<void> => page.key("Enter", { keyCode: 13, text: "\r" });
const openSettings = async (page: Page, table: Record<string, string>): Promise<void> => {
  await open(page, { meta: { fastModeSupported: true }, ...TALK }, { table });
  await press(page, ".settings-chip");
  await page.until("the menu", has(".st"));
};
const row = (words: string): string => `[...document.querySelectorAll('.st .st-row')].find((node) => node.innerText.includes(${JSON.stringify(words)}))`;
const plugins = (isInstalled: boolean): object => ({ home: "/", catalog: { plugins: [{ id: "delayed-action", source: "npm:delay" }] }, states: { plugins: [{ id: "delayed-action", isInstalled }], dashboard: [], advice: [] }, updates: null, conflicts: [], reload: { hasPendingChanges: false, isReloading: false, error: null, finished: 0 } });

try {
  await runChecks("composer", [
    ["a model is found by typing, taken by Return, and the menu waits for the answer", async (page) => {
      // parity: P02-226, P03-122, P03-126, P03-136, P02-221
      await openSettings(page, { "session.runtimeOptions": `() => (${refused("not now")})` });
      near((await page.box(".st"))!.width, 264, 1, "the menu");
      await page.evaluate(`${row("Model")}.click()`);
      await page.until("why there is no list", "document.querySelector('.st-failed')?.innerText.includes('not now')");
      await answers(page, { "session.runtimeOptions": loads(options()), "session.setModel": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" });
      await press(page, ".st-failed button");
      await page.until("the models", "document.querySelectorAll('.st-models .st-row').length === 3");
      same(await page.evaluate("[document.activeElement.matches('.st-search input'), document.querySelector('.st-models [aria-selected=true]').title]"), [true, "Model B"]);
      const active = "document.querySelector('.st-models .is-active')?.title ?? null";
      await page.key("ArrowUp", { keyCode: 38 });
      same(await page.evaluate(active), "Model A");
      for (let count = 0; count < 5; count += 1) await page.key("ArrowDown", { keyCode: 40 });
      await page.until("the end holds", `${active} === 'Model C'`);
      await page.type("a");
      await page.until("the first match takes over", `${active} === 'Model A'`);
      await enter(page);
      await page.until("sent", "__picky.source.sent.some(({ name }) => name === 'session.setModel')");
      same(await page.evaluate("document.querySelector('.st') !== null"), true);
      await page.evaluate(`globalThis.__answer(${accepted})`);
      await page.until("done, it closes", "document.querySelector('.st') === null");
      await press(page, ".settings-chip");
      await page.until("open again on its first page", `${row("Thinking")} !== undefined`);
    }],
    ["a change that fails is marked beside the chip and leaves what was there", async (page) => {
      // parity: P02-220, P03-135, P03-132, P03-137
      await openSettings(page, { "session.runtimeOptions": loads(options()), "session.setThinking": `() => (${refused("no such level")})` });
      await page.until("it can be opened", `${row("Thinking")}?.disabled === false`);
      await page.evaluate(`${row("Thinking")}.click()`);
      await page.until("the levels", `${row("High")} !== undefined`);
      same((await text(page, ".st .st-row")).length, 2);
      await page.move(await page.centre(".st .st-row:last-child"));
      await page.until("a row lights up", "getComputedStyle(document.querySelector('.st [data-hover].st-row'), '::before').backgroundColor !== 'rgba(0, 0, 0, 0)'");
      await page.key("Escape", { keyCode: 27 });
      await page.until("back", `${row("Model")} !== undefined`);
      await page.evaluate(`${row("Thinking")}.click()`);
      await page.until("again", `${row("High")} !== undefined`);
      await page.evaluate(`${row("High")}.click()`);
      await page.until("the mark", has(".st-note"));
      same(await page.evaluate("[document.querySelector('.st-note').title, document.querySelector('.st-note').getAttribute('aria-label').includes('no such level'), document.querySelector('.st'), document.querySelector('.settings-chip').innerText.includes('medium')]"), ["no such level", true, null, true]);
    }],
    ["Fast mode says once what it costs", async (page) => {
      // parity: P02-227
      await openSettings(page, { "session.runtimeOptions": loads(options()) });
      await page.evaluate(`localStorage.clear(); ${row("Fast")}.click()`);
      await page.until("the notice", has(".st-notice"));
      same(await sent(page, "session.setFast"), []);
      await press(page, ".st-notice .is-primary");
      await page.until("it was turned on", "__picky.source.sent.some(({ name }) => name === 'session.setFast')");
      await page.until("and the menu is back", `${row("Fast")} !== undefined`);
    }],
    ["the list of all models is edited, refused when it changed elsewhere, and shown short once it was applied", async (page) => {
      // parity: P02-225, P03-127, P03-129, P03-130, P03-131
      await openSettings(page, { "session.runtimeOptions": loads(options({ currentModel: { provider: "mock", modelId: "d" }, projectScope: { mode: "exact", patterns: ["mock/a"], editable: true } })), "models.setScope": `() => (${refused("changed", "picky_model_scope_conflict")})` });
      await page.evaluate(`${row("Model")}.click()`);
      await page.until("outside the list", "document.querySelector('.st-warning')?.innerText.includes('mock/d')");
      await press(page, ".st > .st-row.is-secondary");
      await page.until("the editor", "document.querySelectorAll('.st-scope .st-models .st-row').length === 4");
      same(await page.evaluate("[document.querySelector('.st-models').offsetHeight, document.querySelector('.st-info') !== null, [...document.querySelectorAll('.st-models .st-row')].map((node) => node.getAttribute('aria-selected')).join()]"), [96, true, "true,true,true,false"]);
      const apply = "document.querySelector('.st-scope [type=submit]')";
      for (const index of [0, 1, 2]) await page.evaluate(`document.querySelectorAll('.st-models .st-row')[${index}].click()`);
      await page.until("nothing chosen cannot be applied", `${apply}.disabled`);
      await page.evaluate("document.querySelectorAll('.st-models .st-row')[3].click()");
      await page.until("one can", `!${apply}.disabled`);
      await page.evaluate(`${apply}.click()`);
      await page.until("the conflict", has(".st-scope [role=alert]"));
      same(await sent(page, "models.setScope"), [{ mode: "exact", patterns: ["mock/d"], expectedRevision: "r1" }]);
      same(await page.evaluate("document.querySelectorAll('.st-models .st-row')[3].getAttribute('aria-selected')"), "true");
      await answers(page, { "session.runtimeOptions": loads(options({ models: [model("d")], currentModel: { provider: "mock", modelId: "d" } })) });
      await page.evaluate(`${apply}.click()`);
      await page.until("the short list has the new state", "document.querySelector('.st-scope') === null && document.querySelectorAll('.st-models .st-row').length === 1");
      await answers(page, { "session.runtimeOptions": loads(options({ globalScope: { mode: "exact", patterns: ["mock/*"], editable: false, reason: "advancedPatterns", resolvedModelIds: ["mock/a"] } })) });
      await page.key("Escape", { keyCode: 27 });
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed", "document.querySelector('.st') === null");
      await press(page, ".settings-chip");
      await page.evaluate(`${row("Model")}.click()`);
      await page.until("the list", "document.querySelectorAll('.st-models .st-row').length === 3");
      await press(page, ".st > .st-row.is-secondary");
      await page.until("read only, and what it comes to", `document.querySelector('.st-scope .st-warning') && ${apply}.disabled && [...document.querySelectorAll('.st-models .st-row')].every((node) => node.disabled) && document.querySelectorAll('.st-models [aria-selected=true]').length === 1`);
    }],
    ["a time of one's own is typed, picked from the quarters or the month, and Return schedules", async (page) => {
      // parity: P02-200, P03-149, P03-150, P03-151, P03-152, P03-153, P03-154, P03-155, P03-156
      await open(page, TALK);
      await compose(page, "later");
      await press(page, ".send-chevron");
      await page.until("the menu", has(".tm"));
      await page.evaluate("[...document.querySelectorAll('.tm .st-row')].at(-1).click()");
      await page.until("the time", "document.activeElement?.matches('.tm-chip input')");
      same(await page.evaluate("new Date().getMinutes() === 0 || /:00/.test(document.querySelector('.tm-chip input').value)"), true);
      near((await page.box(".tm-chip.is-time"))!.width, 96, 0.5, "the time's chip");
      const type = async (words: string): Promise<void> => { await page.evaluate("document.querySelector('.tm-chip input').select()"); await page.type(words); };
      const submit = "document.querySelector('.tm [type=submit]')";
      const status = "document.querySelector('.tm footer > span')";
      await type("25");
      await page.until("half a time is not marked", `${submit}.disabled && ${status}.innerText === ''`);
      await enter(page);
      await page.until("a finished one is", `${status}.className === 'st-error' && ${status}.innerText !== ''`);
      // Tomorrow every hour is ahead.
      await press(page, ".tm-chip.is-day");
      await page.until("the days", "document.querySelectorAll('.hud-menu-item').length === 15");
      ok((await text(page, ".hud-menu-item"))[0]!.startsWith("Today \u00b7 "), "today comes first");
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[1].click()");
      await page.until("a menu inside is not a press outside", "document.querySelector('.hud-menu') === null && document.querySelector('.tm-chip.is-day').innerText.startsWith('Tomorrow')");
      for (const [typed, shown] of [["1530", "3:30 PM"], ["3pm", "3:00 PM"], ["\uc624\ud6c4 3\uc2dc \ubc18", "3:30 PM"], ["15", "3:00 PM"]] as const) {
        await type(typed);
        await page.evaluate("document.querySelector('.tm-chip input').blur()");
        await page.until(`${typed} is ${shown}`, `document.querySelector('.tm-chip input').value.replace(/\\s/g, ' ') === ${JSON.stringify(shown)}`);
      }
      await press(page, ".tm-chip.is-time button");
      await page.until("the quarters, the time in view", "document.querySelectorAll('.hud-menu-item').length === 96 && (() => { const [at, box] = ['.hud-menu-item[aria-checked=true]', '.hud-menu'].map((name) => document.querySelector(name).getBoundingClientRect()); return at.top >= box.top && at.bottom <= box.bottom; })()");
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[37].click()");
      await page.until("a quarter past nine", "document.querySelector('.tm-chip input').value.startsWith('9:15')");
      await press(page, ".tm-chip.is-day");
      await page.until("the days again", has(".hud-menu-item"));
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].at(-1).click()");
      await page.until("the month", "document.querySelectorAll('.tm-month > div:last-child > button').length === 42");
      near((await page.box(".tm-month > div:last-child > button"))!.height, 28, 0.5, "a day");
      const today = await page.evaluate("[...document.querySelectorAll('.tm-month > div:last-child > button')].findIndex((node) => node.matches('[data-today]'))") as number;
      same(await page.evaluate(`[...document.querySelectorAll('.tm-month > div:last-child > button')].slice(0, ${today}).every((node) => node.disabled)`), true);
      await page.evaluate("document.querySelectorAll('.tm-month > header > button')[1].click()");
      await page.evaluate("[...document.querySelectorAll('.tm-month > div:last-child > button:not(:disabled)')].at(-1).click()");
      await page.until("a day of the next month", "document.querySelector('.tm-month') === null && !/Today|Tomorrow/.test(document.querySelector('.tm-chip.is-day').innerText)");
      await page.evaluate("document.querySelector('.tm-chip input').focus()");
      await enter(page);
      await page.until("scheduled", "document.querySelector('.tm') === null && __picky.source.sent.some(({ name }) => name === 'session.schedule')");
      const [{ text: words, delayMs }] = await sent(page, "session.schedule") as [{ text: string; delayMs: number }];
      ok(words === "later" && delayMs > 86_400_000, `in ${delayMs} ms`);
    }],
    ["sending later needs its plug-in, which the menu installs, and takes no screen along", async (page) => {
      // parity: P02-201, P02-202, P02-203, P03-146
      await open(page, TALK, { table: { "plugins.runPackage": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" } });
      await setDock(page, "plugins", plugins(false));
      await compose(page, "later");
      await press(page, ".send-chevron");
      await page.until("the menu", has(".tm-plugin"));
      same(await page.evaluate("[...document.querySelectorAll('.tm .st-row')].map((node) => node.disabled)"), [false, true, true, true, true]);
      await press(page, ".tm-plugin .st-button");
      same(await sent(page, "plugins.runPackage"), [{ operation: "install", source: "npm:delay" }]);
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed", "document.querySelector('.tm') === null");
      await page.evaluate("globalThis.__answer({ ok: true, value: { ok: false, message: 'npm said no', isChanged: false } })");
      await page.until("the failure is above the composer", "document.querySelector('.hud-card-above').innerText.includes('npm said no')");
      await setDock(page, "plugins", plugins(true));
      await setDock(page, "ui", { selectedSessionId: null, armedTarget: { sessionId: "one", sticky: true, revision: 0 }, cardRequest: null, notices: [] });
      await page.until("armed", has(".ab-armed"));
      await press(page, ".send-chevron");
      await page.until("off, with the reason", "document.querySelectorAll('.tm .st-row')[1]?.disabled && document.querySelectorAll('.tm .st-row')[1].title === 'Scheduled messages send text only.'");
    }],
    ["a pasted Picky link becomes a chip with its title, once, and goes with the message", async (page) => {
      // parity: P02-161, P02-162, P02-163
      await open(page, TALK);
      await page.click(".composer-editor");
      const chips = "[...document.querySelectorAll('.rf-chip')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim())";
      same(await paste(page, "picky://hub/meetings"), false);
      await page.until("a page", `JSON.stringify(${chips}) === '["Hub \u203a Meetings"]'`);
      await paste(page, "picky://hub/meetings");
      await paste(page, "picky://meeting/m1?t=1:23");
      await paste(page, "picky://inbox/gone");
      await page.until("both lists are awaited", "document.querySelectorAll('.rf-chip.is-loading').length === 2");
      const list = (entries: object[]): object => ({ items: entries, more: 0, moreVersion: 0 });
      await setDock(page, "meetings", { loaded: true, meetings: list([{ id: "m1", title: "Pricing" }]), settings: null, personas: [] });
      await setDock(page, "mailbox", { loaded: true, revision: 1, items: list([]), usage: null });
      await page.until("their titles", `JSON.stringify(${chips}) === '["Hub \u203a Meetings","Pricing 1:23","Inbox item not found"]'`);
      ok(await page.evaluate("document.querySelector('.rf-chip.is-notFound').title.length > 20"), "it says why");
      same([await paste(page, "see picky://hub/usage"), await paste(page, "picky://nowhere/x")], [true, true]);
      await press(page, ".rf-chip.is-notFound button");
      same(await page.evaluate("document.querySelector('.send-main').disabled"), false);
      await press(page, ".send-main");
      await page.until("they went", "document.querySelector('.rf-chip') === null");
      same((await sent(page, "session.send")).at(-1), { sessionId: "one", text: "", kind: "followUp", attachments: ["picky://hub/meetings", "picky://meeting/m1?t=1:23"] });
      await compose(page, "!open ");
      same(await paste(page, "picky://hub/meetings"), true);
    }],
    ["the list colors the word it is about, is not steered by the pointer, and drops answers that came too late", async (page) => {
      // parity: P02-175, P02-176, P02-177, P02-178
      const query = "({ lines }) => new Promise((resolve) => { (globalThis.__asked ??= []).push({ line: lines[0], resolve: (label) => resolve({ ok: true, value: { generation: 1, prefix: lines[0].split(' ').at(-1), items: [{ value: label, label }, { value: label + '2', label: label + '2' }] } }) }); })";
      await open(page, { ...TALK, resourcesRevision: 1 }, { table: { "session.autocomplete.capabilities": loads({ triggerCharacters: ["@"], generation: 1 }), "session.autocomplete.query": query } });
      await compose(page, "see @ca");
      await page.until("asked", "globalThis.__asked?.length === 1");
      await page.type("r");
      await page.until("asked again", "globalThis.__asked.length === 2");
      await page.evaluate("globalThis.__asked[0].resolve('old.ts')");
      await pause(80);
      same(await page.evaluate("document.querySelector('.slash-panel')"), null);
      await page.evaluate("globalThis.__asked[1].resolve('cart.ts')");
      await page.until("the list and its word", "document.querySelector('.slash-panel') && document.querySelector('.composer-match mark')?.textContent === '@car'");
      const places = await page.evaluate("(() => { const mark = document.querySelector('.composer-match').getBoundingClientRect(); const field = document.querySelector('.composer-editor').getBoundingClientRect(); const font = (name) => getComputedStyle(document.querySelector(name)).font; return [mark.x - field.x, mark.y - field.y, font('.composer-match') === font('.composer-editor')]; })()");
      same(places, [0, 0, true]);
      await page.move(await page.centre(".slash-row:last-child"));
      await pause(120);
      same(await page.evaluate("[...document.querySelectorAll('.slash-row')].map((node) => node.getAttribute('aria-selected'))"), ["true", "false"]);
      const capabilities = async (): Promise<number> => (await sent(page, "session.autocomplete.capabilities")).length;
      const before = await capabilities();
      await change(page, { resourcesRevision: 2 });
      await page.until("asked for its triggers again", `__picky.source.sent.filter(({ name }) => name === 'session.autocomplete.capabilities').length > ${before}`);
      await page.until("and for the same words", "globalThis.__asked.length === 3");
    }],
    ["the button says what a click will do", async (page) => {
      // parity: P02-184, P02-192, P02-230
      await open(page, TALK);
      const title = "document.querySelector('.send-main').title";
      const said = new Set<string>([await page.evaluate(title) as string]);
      for (const words of ["hello", "!ls", "!!ls"]) {
        await page.evaluate("document.querySelector('.composer-editor').select()");
        await compose(page, words);
        await page.until(words, `${title}.length > 0`);
        await page.evaluate("document.querySelector('.composer-editor').select()");
        await page.type(words);
        said.add(await page.evaluate(title) as string);
      }
      same(said.size, 4);
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("after it");
      await change(page, { meta: { status: "running", lastSummary: "Compacting conversation", agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "compacting", controlGeneration: 1 } } });
      await page.until("while it compacts too", `${title}.toLowerCase().includes('compact')`);
      await press(page, ".send-main");
      await page.until("taken", "__picky.source.sent.some(({ name }) => name === 'session.send')");
      same(await page.evaluate("[document.querySelector('.toolbar-icon.is-stop').offsetWidth, document.querySelector('.toolbar-icon.is-stop').offsetHeight]"), [28, 28]);
    }],
    ["the field lights up where typing lands, and forgets its past when its text comes from elsewhere", async (page) => {
      // parity: P02-130, P02-147
      await open(page, TALK);
      const fill = "getComputedStyle(document.querySelector('.composer')).backgroundColor";
      await page.evaluate("document.activeElement.blur()");
      const idle = await page.evaluate(fill);
      await page.click(".composer-editor");
      await page.until("lit", `${fill} !== ${JSON.stringify(idle)}`);
      await page.evaluate("document.hasFocus = () => false; window.dispatchEvent(new Event('blur'))");
      await page.until("a window without the keyboard is idle", `${fill} === ${JSON.stringify(idle)}`);
      await page.evaluate("delete document.hasFocus; window.dispatchEvent(new Event('focus'))");
      await page.type("abc");
      const undo = (): Promise<unknown> => page.evaluate("document.execCommand('undo')");
      await undo();
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
      await page.type("mine");
      await page.evaluate("(() => { let state; __picky.source.subscribe('draft/one', (next) => { state = next; })(); __picky.source.set('draft/one', { ...state, text: 'given back', editorRevision: 99 }); })()");
      await page.evaluate("new Promise((done) => setTimeout(done, 700))");
      await page.evaluate("(() => { let state; __picky.source.subscribe('draft/one', (next) => { state = next; })(); __picky.source.set('draft/one', { ...state, text: 'given back again', editorRevision: 100 }); })()");
      await page.until("the other text", "document.querySelector('.composer-editor').value === 'given back again'");
      await undo();
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "given back again");
    }],
  ]);
} finally {
  await site.close();
}
