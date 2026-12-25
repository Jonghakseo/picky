#!/usr/bin/env tsx
/** What stands around the card and the dock, in a real browser, on recorded states. `pnpm --dir web/desktop run check:panels [name part ...]`. */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { nearestGrid, type GlyphGrids } from "@ui/icon/Glyph";
import { SYMBOLS } from "@ui/icon/symbols.generated";
import type { CommandName } from "../../client-core/src/page/protocol";
import type { Rect } from "../src/dock/layout";
import { DETAIL, github, LIVE, meeting, meetingDetail, meetingsState, minute, pullRequest } from "../src/testing/panels";
import { serveRecordings } from "./browser.mjs";
import { near, ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const meetingDesk = (await build({ entryPoints: [fileURLToPath(new URL("meeting-desk-page.ts", import.meta.url))], bundle: true, write: false, format: "iife", platform: "browser" })).outputFiles[0]!.text;
const AREA = { width: 1400, height: 860 };
const CTRL = 2;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (page: Page, name: CommandName): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
const texts = (page: Page, selector: string): Promise<string[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`);
const has = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
/** Answers by command name; `value` may be a function's source, which gets the arguments. Everything else is accepted. */
const answers = (page: Page, table: Record<string, string>, otherwise = "{ ok: true, value: null }"): Promise<void> => page.evaluate(`(() => { const table = { ${Object.entries(table).map(([name, source]) => `${JSON.stringify(name)}: ${source}`).join(", ")} }; __picky.source.answer = (name, args) => (name in table ? table[name](args) : (${otherwise})); })()`);
const REFUSED = "{ ok: false, error: { code: 'no', message: 'The Host said no.', uncertain: false } }";
const NO_SHELL = "() => ({ ok: false, error: { code: 'noShell', message: 'This needs the Picky app.', uncertain: false } })";
const DETAIL_PAGE = "({ toolCallId, part }) => ({ ok: true, value: { status: 'ready', text: part === 'arguments' ? JSON.stringify({ command: 'pnpm test --all', title: 'Run the tests' }) : 'original of ' + toolCallId } })";

async function start(page: Page, recording: string, { area = AREA, lang = "en" } = {}): Promise<void> {
  await page.size(area.width, area.height);
  await page.open(`${site.origin}/?lang=${lang}&theme=light&recording=${recording}`);
  await page.evaluate(meetingDesk);
  await page.move({ x: 5, y: 5 });
}
async function open(page: Page, table: Record<string, string> = {}, options: Parameters<typeof start>[2] = {}): Promise<void> {
  await start(page, "panels", options);
  await answers(page, { "session.toolDetail": DETAIL_PAGE, "github.action": "() => ({ ok: true, value: { ok: true } })", ...table });
  await page.click('[data-row="one"]');
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .cx-line')");
}
/** The card with a last reply of sixty paragraphs. */
async function openLong(page: Page): Promise<void> {
  const long = Array.from({ length: 60 }, (_, index) => `Paragraph ${index} of a long answer that has to be read in more than one sitting.`).join("\n\n");
  await open(page);
  await alter(page, "session/one", `(state) => { const { messages } = state.session; const last = messages.items.findLastIndex(({ kind }) => kind === 'agent_text'); return { ...state, session: { ...state.session, messages: { ...messages, items: messages.items.map((item, index) => (index === last ? { ...item, text: ${JSON.stringify(long)} } : item)) } } }; }`);
  await page.until("the long answer", "document.querySelector('[data-card]').innerText.includes('Paragraph 59')");
}
/** The turn's calls, unfolded. */
async function unfold(page: Page): Promise<void> {
  await page.evaluate("(() => { const list = document.querySelector('.sm-line.is-open'); list?.click(); document.querySelector('.room-scroll').scrollTop = 0; document.querySelector('.activity-head').click(); })()");
  await page.until("its calls", "document.querySelectorAll('.ac-row').length === 12");
}
/** Changes a topic as the Host would; `change` is a function's source. */
const alter = (page: Page, topic: string, change: string): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe(${JSON.stringify(topic)}, (next) => { state = next; })(); source.set(${JSON.stringify(topic)}, (${change})(state)); })()`);
/** A second Pickle in the dock, which says the same as the first. */
async function addPickle(page: Page): Promise<void> {
  await page.evaluate("(() => { const { source } = __picky; for (const topic of ['session', 'draft']) { let state; source.subscribe(topic + '/one', (next) => { state = next; })(); if (state) source.set(topic + '/two', state.session ? { ...state, session: { ...state.session, meta: { ...state.session.meta, id: 'two', status: 'completed' } } } : state); } })()");
  await alter(page, "dock", "(dock) => ({ ...dock, rows: { ...dock.rows, two: { ...dock.rows.one, id: 'two', title: 'Another one', status: 'completed' } }, entries: [...dock.entries, { kind: 'session', id: 'two' }] })");
  await page.until("its row", "document.querySelector('[data-row=two]')");
}
const press = (page: Page, selector: string): Promise<void> => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
/** A click where the control is once it stands still: a popover that grows moves up from the edge of the screen. */
async function tap(page: Page, selector: string): Promise<void> {
  await page.evaluate(`new Promise((done) => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: "nearest" }); let last = ""; const look = () => { const { x, y } = node.getBoundingClientRect(); const now = x + " " + y; if (now === last) done(true); else { last = now; setTimeout(look, 50); } }; look(); })`);
  await page.click(selector);
}
const setGithub = (page: Page, more: Parameters<typeof pullRequest>[0], session: object = {}): Promise<void> => page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(more), session))})`);
const box = async (page: Page, selector: string): Promise<Rect> => {
  const found = await page.box(selector) as Rect | null;
  if (!found) throw new Error(`nothing matches ${selector}`);
  return found;
};

try {
  await runChecks("panels", [
    ["a finished turn lists its calls, twelve at first, and one of them opens beside the card", async (page) => {
      // parity: P21-210, P01-132, P01-133, P01-134, P01-135, P01-137, P08-001
      await open(page);
      await unfold(page);
      same(await texts(page, ".activity-title"), ["Completed in 10m \u00b7 14 tool calls"]);
      same((await texts(page, ".ac-row")).slice(0, 3), ["cart.ts src", "Run the tests Failed", "cart.ts src"]);
      same(await texts(page, ".ac-more"), ["Show 2 More"]);
      await press(page, ".ac-more");
      await page.until("all of them", "document.querySelectorAll('.ac-row').length === 14");
      await page.evaluate("document.querySelectorAll('.ac-row')[1].click()");
      await page.until("the call is beside the card", has(".hud-side-panel .pn-call"));
      const [card, panel] = [await box(page, "[data-card]"), await box(page, ".hud-side-panel")];
      same([panel.x + panel.width + 10, panel.width], [card.x, 600]);
      near(panel.y, card.y, 1, "tops aligned");
      near(panel.height, card.height, 1.5, "as tall as the card");
      same(await page.evaluate("[...document.querySelectorAll('.ac-row')].map((node) => node.getAttribute('aria-current')).indexOf('true')"), 1);
      // The original replaces the preview, read by the call's id.
      await page.until("its original", "document.querySelector('.pn-call').textContent.includes('original of t2')");
      ok((await sent(page, "session.toolDetail")).some((args) => JSON.stringify(args) === '{"sessionId":"one","toolCallId":"t2","part":"result"}'), "asked of the Host");
      ok((await texts(page, ".pn-position"))[0]!.replace(/\s/g, "").startsWith("2/14"), "the turn's other calls are a step away");
      // Pressing it again puts it away.
      await page.evaluate("document.querySelectorAll('.ac-row')[1].click()");
      await page.until("it closed", "document.querySelector('.hud-side-panel') === null && document.querySelector('.ac-row[aria-current]') === null");
    }],
    ["the calls in a bubble are running, done or failed by the Host's word, those of older records too", async (page) => {
      // parity: P07-233
      await open(page);
      await alter(page, "session/one", "(state) => ({ ...state, session: { ...state.session, tools: { ...state.session.tools, items: state.session.tools.items.map((tool, index) => ({ ...tool, status: ['started', 'running', 'succeeded', 'failed', 'error'][index] ?? tool.status })) } } })");
      await unfold(page);
      same(await page.evaluate("[...document.querySelectorAll('.ac-row')].slice(0, 5).map((node) => [...node.classList].find((name) => name.startsWith('is-')))"), ["is-running", "is-running", "is-succeeded", "is-failed", "is-failed"]);
    }],
    ["the working line opens what the request ran, a call goes on top of it, and Back returns", async (page) => {
      // parity: P08-007, P21-210
      await open(page, { "shell.openWindow": NO_SHELL });
      await press(page, ".presence");
      await page.until("the work process", "document.querySelector('.hud-side-panel .pn-work-list')?.innerText.includes('빌드부터 해 볼게요')");
      await press(page, ".pn-work-row");
      await page.until("the call on top", has('.hud-side-panel [data-page="toolCalls"]'));
      await page.key("[", { code: "BracketLeft", keyCode: 219, modifiers: CTRL });
      await page.until("back", "document.querySelector('.hud-side-panel [data-page=toolCalls]') === null && document.querySelector('[data-page=workProcess]')");
      await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
      await page.until("the same calls in a window", "document.querySelector('[data-window=toolHistory]')?.innerText.includes('Build') && document.querySelector('.hud-side-panel') === null");
    }],
    ["a reply opens as a report beside the card, and Esc closes the report before the card", async (page) => {
      // parity: P05-065, P05-196, P05-197, P07-163, P21-208
      await open(page);
      await press(page, ".by-button.is-report");
      await page.until("the report", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('합계 보고서')");
      await page.evaluate("document.querySelector('.composer-editor').focus()");
      await page.key("Escape", { keyCode: 27 });
      await page.until("the report is gone", "document.querySelector('.hud-side-panel') === null");
      same([await sent(page, "session.abort"), await page.evaluate("document.querySelector('[data-card]') !== null")], [[], true]);
      await press(page, ".by-button.is-report");
      await page.until("open again", has(".hud-side-panel"));
      // Another Pickle's card has no part in it: there Esc is for the card.
      await addPickle(page);
      await page.click('[data-row="two"]');
      await page.until("the other card", "document.querySelector('[data-card=two] .composer-editor') && document.querySelector('.hud-side-panel') === null");
      await page.evaluate("document.activeElement.blur()");
      await page.key("Escape", { keyCode: 27 });
      await page.until("the other card closed", "document.querySelector('[data-card]') === null");
    }],
    ["Ctrl+W in the panel closes the panel and not its card, also where the Korean input source names the key", async (page) => {
      // parity: P07-181
      await open(page);
      const closes = async (opener: string, part: string, key: string): Promise<void> => {
        await press(page, opener);
        await page.until(part, `document.querySelector('.hud-side-panel ${part}')?.contains(document.activeElement)`);
        await page.key(key, { code: "KeyW", keyCode: 87, modifiers: CTRL });
        await page.until("the panel is gone", "document.querySelector('.hud-side-panel') === null");
        same(await page.evaluate("document.querySelector('[data-card]') !== null"), true);
      };
      await closes(".by-button.is-report", ".pn-report", "w");
      await closes(".by-button.is-report", ".pn-report", "\u3148");
      await closes(".presence", ".pn-work", "\u3148");
    }],
    ["a report after the work process or a call in the panel is drawn anew: no search, and from its start", async (page) => {
      // parity: P07-182
      await openLong(page);
      const last = "[...document.querySelectorAll('.by .by-button.is-report')].at(-1)";
      const report = async (): Promise<void> => { await page.evaluate(`${last}.click()`); await page.until("the report", "document.querySelector('.hud-side-panel .pn-report-text')?.innerText.includes('Paragraph 59')"); };
      const state = "[document.querySelector('.hud-side-panel .pn-search input')?.value ?? null, document.querySelector('.hud-side-panel .pn-report-scroll').scrollTop]";
      const search = async (): Promise<void> => {
        await page.key("f", { code: "KeyF", keyCode: 70, modifiers: CTRL });
        await page.until("the search", "document.activeElement?.closest('.pn-search')");
        await page.type("Paragraph 0");
        await page.until("its match", "document.querySelector('.pn-search-count').textContent === '1 / 1'");
        await page.evaluate("document.querySelector('.hud-side-panel .pn-report-scroll').scrollTop = 500");
        await page.until("the page knows", `JSON.stringify(${state}) === '["Paragraph 0",500]'`);
        await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
      };
      await report();
      await search();
      // Straight from the report to the work process and back.
      await press(page, ".presence");
      await page.until("the work process", has(".hud-side-panel .pn-work"));
      await report();
      same(await page.evaluate(state), [null, 0]);
      // And with the panel closed in between.
      await search();
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      await page.until("closed", "document.querySelector('.hud-side-panel') === null");
      await unfold(page);
      await press(page, ".ac-row");
      await page.until("a call", has(".hud-side-panel .pn-call"));
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed again", "document.querySelector('.hud-side-panel') === null");
      await report();
      same(await page.evaluate(state), [null, 0]);
    }],
    ["the button of the message that is open beside the card stays in sight and lit, and no other does", async (page) => {
      // parity: P07-162
      await open(page);
      await alter(page, "session/one", "(state) => { const { messages } = state.session; const reply = messages.items.findLast(({ kind }) => kind === 'agent_text'); return { ...state, session: { ...state.session, messages: { ...messages, items: [...messages.items, { ...reply, id: 'later', text: 'A later answer. '.repeat(20) }] } } }; }");
      await page.until("the later answer", "document.querySelector('[data-card]').innerText.includes('A later answer')");
      const buttons = "[...document.querySelectorAll('.by .by-button.is-report')]";
      ok(await page.evaluate(`${buttons}.length`) as number >= 2, "two replies to tell apart");
      const looks = (): Promise<string[][]> => page.evaluate(`${buttons}.map((node) => { const style = getComputedStyle(node); return [style.opacity, style.backgroundColor, style.color, node.getAttribute('aria-pressed'), node.title]; })`);
      const expected = await page.evaluate("(() => { const node = document.createElement('i'); node.style.cssText = 'background: var(--ds-color-accent-subtle); color: var(--ds-color-accent-text)'; document.querySelector('.hud-card').append(node); const { backgroundColor, color } = getComputedStyle(node); node.remove(); return [backgroundColor, color]; })()") as string[];
      const before = await looks();
      ok(before.every(([opacity, , , pressed]) => opacity === "0" && pressed === "false"), "none in sight without the pointer");
      await page.evaluate(`${buttons}.at(-1).click()`);
      await page.until("the report", has(".hud-side-panel .pn-report"));
      await page.move({ x: 5, y: 5 });
      await page.until("only its own is in sight", `${buttons}.every((node, index, all) => getComputedStyle(node).opacity === (index === all.length - 1 ? '1' : '0'))`);
      const after = await looks();
      same(after.at(-1), ["1", ...expected, "true", "Close Panel"]);
      same(after.slice(0, -1), before.slice(0, -1));
      await page.evaluate(`${buttons}.at(-1).click()`);
      await page.until("it goes with its report", `document.querySelector('.hud-side-panel') === null && getComputedStyle(${buttons}.at(-1)).opacity === '0'`);
    }],
    ["the button shows where a report will open: a panel on the left or the right, or a window", async (page) => {
      // parity: P07-160
      await open(page);
      const look = (): Promise<unknown> => page.evaluate("(() => { const node = document.querySelector('.by-button.is-report'); return [node.dataset.side, node.title, node.getAttribute('aria-label'), [...node.querySelectorAll('path')].map((path) => path.getAttribute('d'))]; })()");
      const icons = (["sidebar.left", "sidebar.right", "macwindow"] as const).map((name) => { const grids: GlyphGrids = SYMBOLS[name].regular; return grids[nearestGrid(grids, 11) as keyof GlyphGrids]; });
      same(new Set(icons.map(String)).size, 3);
      same(await look(), ["left", "Open in side panel", "Open in side panel", icons[0]]);
      await page.evaluate("__picky.store.update({ position: { side: 'left', anchorPercent: 50 } })");
      await page.until("the dock is on the left", "document.querySelector('.by-button.is-report').dataset.side === 'right'");
      same(await look(), ["right", "Open in side panel", "Open in side panel", icons[1]]);
      await page.size(900, 760);
      await page.until("no room", "document.querySelector('.by-button.is-report').dataset.side === 'none'");
      same(await look(), ["none", "Open this message as a report", "Open this message as a report", icons[2]]);
    }],
    ["the panel follows its card, comes back with the dock, and goes with its card, another Pickle or the room beside it", async (page) => {
      // parity: P07-171
      await open(page);
      const boxes = async (): Promise<[Rect, Rect]> => [await box(page, "[data-card]"), await box(page, ".hud-side-panel")];
      const beside = async (): Promise<void> => {
        const [card, panel] = await boxes();
        same(panel.x + panel.width + 10, card.x);
        near(panel.y, card.y, 1, "tops aligned");
        near(panel.height, card.height, 1.5, "as tall as the card");
      };
      const report = async (): Promise<void> => {
        await press(page, "[data-card] .by-button.is-report");
        await page.until("the report", has(".hud-side-panel .pn-report"));
      };
      const gone = "document.querySelector('.hud-side-panel') === null";
      await addPickle(page);
      await report();
      await beside();
      const [before] = await boxes();
      await page.evaluate("__picky.store.update({ cardSize: { width: 500, height: 560 } })");
      await page.until("the card has another size", `document.querySelector('[data-card]').getBoundingClientRect().width === 500 && document.querySelector('.hud-side-panel').getBoundingClientRect().right + 10 === document.querySelector('[data-card]').getBoundingClientRect().x`);
      await beside();
      await page.evaluate("__picky.store.update({ position: { side: 'right', anchorPercent: 20 } })");
      await page.until("the card moved", `document.querySelector('[data-card]').getBoundingClientRect().y !== ${before.y}`);
      await beside();
      // Its card closes.
      await press(page, ".hud-card-close");
      await page.until("it goes with its card", gone);
      await page.click('[data-row="one"]');
      await page.until("the card again", "document.querySelector('[data-card=one]:not(.is-opening) .by-button.is-report')");
      same(await page.evaluate(gone), true);
      // Another Pickle's card takes the place.
      await report();
      await page.click('[data-row="two"]');
      await page.until("the other card", `document.querySelector('[data-card=two]') && ${gone}`);
      await page.click('[data-row="one"]');
      await page.until("the first one", "document.querySelector('[data-card=one]:not(.is-opening) .by-button.is-report')");
      same(await page.evaluate(gone), true);
      // The minimized dock closes its card, and the panel with it.
      await report();
      await press(page, ".dock-notch");
      await page.until("minimized", `document.querySelector('.dock-minimized') && ${gone}`);
      await press(page, ".dock-minimized");
      await page.until("the dock is back, without a card", "document.querySelector('.dock') && document.querySelector('[data-card]') === null");
      same(await page.evaluate(gone), true);
      // No room is left.
      await page.click('[data-row="one"]');
      await page.until("the card once more", "document.querySelector('[data-card=one]:not(.is-opening) .by-button.is-report')");
      await report();
      await page.size(900, 860);
      await page.until("no room", gone);
      same(await page.evaluate("document.querySelector('[data-card]') !== null"), true);
      await page.size(AREA.width, AREA.height);
      await page.until("room again", "document.querySelector('.by-button.is-report').dataset.side === 'left'");
      same(await page.evaluate(gone), true);
    }],
    ["a report that opens is written as Markdown, and shows without waiting for the disk", async (page) => {
      // parity: P07-167
      // The card holds the beginning of a long message, whose whole is still being read.
      await open(page, { "report.keep": "() => new Promise(() => {})", "session.item": "() => new Promise(() => {})", "session.message": "({ messageId }) => ({ ok: true, value: { id: messageId, kind: 'agent_text', createdAt: '2026-12-20T03:00:00Z', text: 'All of it' } })" });
      await alter(page, "session/one", "(state) => { const { messages } = state.session; return { ...state, session: { ...state.session, messages: { ...messages, items: messages.items.map((item) => (item.kind === 'agent_text' ? { ...item, cut: true, fullHash: 'h' } : item)) } } }; }");
      await press(page, ".by-button.is-report");
      await page.until("the report, although the file is never done", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('합계 보고서')");
      // client-core writes it from the message it has, not from what the card holds.
      await page.until("its file is asked for", "__picky.source.sent.some(({ name }) => name === 'report.keep')");
      same(await sent(page, "report.keep"), [{ fileName: "response-a1.md", sessionId: "one", messageId: "a1" }]);
      await press(page, ".by-button.is-report");
      await page.until("closed", "document.querySelector('.hud-side-panel') === null");
      same((await sent(page, "report.keep")).length, 1);
    }],
    ["a report beside the card shows its file although its message is gone since", async (page) => {
      // parity: P07-206
      await open(page, { "session.message": "({ messageId }) => ({ ok: true, value: { id: messageId, kind: 'agent_text', createdAt: '2026-12-20T03:00:00Z', text: 'All of it' } })" });
      await press(page, ".by-button.is-report");
      await page.until("its file is asked for", "__picky.source.sent.some(({ name }) => name === 'report.keep')");
      await answers(page, { "session.message": `() => (${REFUSED})` });
      await page.evaluate("[...document.querySelectorAll('.hud-side-panel .pn-report-tools .pn-tool')].at(-1).click()");
      await page.until("the menu", has(".hud-side-panel .pn-menu button"));
      await press(page, ".hud-side-panel .pn-menu button");
      await page.until("it is shown", "__picky.source.sent.some(({ name }) => name === 'report.reveal')");
      same(await sent(page, "report.reveal"), [{ fileName: "response-a1.md", sessionId: "one", messageId: "a1" }]);
    }],
    ["the same report opens again where the reader was, also after its card was closed", async (page) => {
      // parity: P07-182
      await openLong(page);
      const last = "[...document.querySelectorAll('.by .by-button.is-report')].at(-1)";
      const show = async (): Promise<void> => { await page.evaluate(`${last}.click()`); await page.until("the report", "document.querySelector('.hud-side-panel .pn-report-text')?.innerText.includes('Paragraph 59')"); };
      const scrolled = "document.querySelector('.hud-side-panel .pn-report-scroll').scrollTop";
      await show();
      same(await page.evaluate(scrolled), 0);
      await page.evaluate(`${scrolled} = 500`);
      await pause(300);
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("the card again", `document.querySelector('[data-card=one]:not(.is-opening)') && ${last}`);
      await show();
      await page.until("where it was", `${scrolled} === 500`);
    }],
    ["every way into a report opens the message it belongs to", async (page) => {
      // parity: P07-165
      await start(page, "transcript");
      await answers(page, {});
      await page.click('[data-row="one"]');
      await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      for (let click = 0; click < 4; click += 1) {
        await page.evaluate("document.querySelector('.history-pill.is-action')?.click()");
        await pause(200);
      }
      const reportOf = async (part: string): Promise<string> => {
        await page.evaluate(`[...document.querySelectorAll('.bubble-unit')].find((node) => node.textContent.includes(${JSON.stringify(part)})).querySelector('.by-button.is-report').click()`);
        await page.until(`the report of ${part}`, has(".hud-side-panel .pn-report"));
        await pause(80);
        const [body] = await texts(page, ".hud-side-panel .pn-report");
        ok(/^\d\d:\d\d message$/.test((await texts(page, ".hud-side-panel .pn-header-title"))[0]!), "named by its time and as a message");
        await page.evaluate("[...document.querySelectorAll('.hud-side-panel .pn-tool')].at(-1).click()");
        await page.until("closed", "document.querySelector('.hud-side-panel') === null");
        return body!;
      };
      ok((await reportOf("deploy-status")).includes("waits for job 1"), "the extension's message");
      await press(page, ".compact-done-head");
      await page.until("the summary", has(".compact-done-report"));
      await press(page, ".compact-done-report");
      await page.until("the kept summary", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('검증이 남았어요')");
    }],
    ["without room beside the card a report opens in a window that says why, with a tab for each", async (page) => {
      // parity: P07-158, P05-198, P20-079, P21-208
      await open(page, { "shell.openWindow": NO_SHELL }, { area: { width: 900, height: 760 } });
      await press(page, ".by-button.is-report");
      await page.until("the window", has('[data-window="report"] .pn-report'));
      same(await page.evaluate("document.querySelector('.hud-side-panel') === null && document.querySelector('.hud-window-toast') !== null"), true);
      const before = await box(page, ".hud-window");
      same([before.y, before.x + before.width], [24, 900 - 24]);
      const title = await box(page, ".pn-window-title");
      const grip = { x: title.x + title.width / 2, y: title.y + title.height - 4 };
      await page.drag(grip, { x: grip.x - 10, y: grip.y + 30 });
      await page.mouse("mouseReleased", { x: grip.x - 10, y: grip.y + 30 });
      await page.until("it moved", `document.querySelector('.hud-window').getBoundingClientRect().y === ${before.y + 30}`);
      const moved = await box(page, ".hud-window");
      same((await page.evaluate("__picky.store.state.value.windows")), { report: moved });
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      await page.until("Ctrl+W closes the window and not the card", "document.querySelector('.hud-window') === null && document.querySelector('[data-card]')");
      await press(page, ".by-button.is-report");
      await page.until("open again", has(".hud-window"));
      same(await box(page, ".hud-window"), moved);
    }],
    ["with a shell reports and tool histories open in windows of their own, and what is beside the card moves there", async (page) => {
      // parity: P07-159, P07-180
      await open(page);
      await press(page, ".by-button.is-report");
      await page.until("the report", has(".hud-side-panel .pn-report"));
      await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
      await page.until("it left the card", "document.querySelector('.hud-side-panel') === null");
      const [report] = await sent(page, "shell.openWindow") as Array<{ window: { kind: string; sessionId: string; messageId: string } }>;
      same([report!.window.kind, report!.window.sessionId, typeof report!.window.messageId], ["report", "one", "string"]);
      await press(page, ".presence");
      await page.until("the work process", has(".pn-work"));
      await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
      await page.until("its window was asked for", "__picky.source.sent.filter(({ name }) => name === 'shell.openWindow').length === 2");
      const history = ((await sent(page, "shell.openWindow")) as Array<{ window: { kind: string; start?: string } }>)[1]!.window;
      same([history.kind, typeof history.start], ["toolHistory", "string"]);
      same(await page.evaluate("[document.querySelector('.hud-window'), document.querySelector('.hud-side-panel')]"), [null, null]);
      // One tool call goes to the tool history as well.
      await unfold(page);
      await press(page, ".ac-row");
      await page.until("the call", has(".hud-side-panel .pn-call"));
      await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
      await page.until("a window for it, and no panel", "__picky.source.sent.filter(({ name }) => name === 'shell.openWindow').length === 3 && document.querySelector('.hud-side-panel') === null");
      same(((await sent(page, "shell.openWindow")) as Array<{ window: { kind: string } }>)[2]!.window.kind, "toolHistory");
      await page.size(900, 760);
      await page.until("no room beside it", "document.querySelector('.by-button.is-report').dataset.side === 'none'");
      await press(page, ".by-button.is-report");
      await page.until("a fourth", "__picky.source.sent.filter(({ name }) => name === 'shell.openWindow').length === 4");
      same(((await sent(page, "shell.openWindow")) as Array<{ window: object }>)[3]!.window, { ...report!.window, noRoom: true });
    }],
    ["the panel beside the card is a rounded card of its own, and a page that was left asks for nothing more", async (page) => {
      // parity: P07-175, P07-178
      await open(page, { "session.toolDetail": "() => ({ ok: true, value: { status: 'pending' } })" });
      await press(page, ".presence");
      await page.until("the work process", has(".hud-side-panel .pn-work-row"));
      same(await page.evaluate("(() => { const [box, panel, edge] = [getComputedStyle(document.querySelector('.hud-side-panel')), getComputedStyle(document.querySelector('.pn-side')), getComputedStyle(document.querySelector('.pn-side'), '::after')]; return [box.borderRadius, box.backgroundColor, box.boxShadow !== 'none', panel.borderRadius, panel.overflow, parseFloat(edge.borderTopWidth) <= 1 && edge.borderTopStyle]; })()"), ["14px", "rgba(0, 0, 0, 0)", true, "14px", "hidden", "solid"]);
      await press(page, ".pn-work-row");
      const asked = "__picky.source.sent.filter(({ name }) => name === 'session.toolDetail').length";
      await page.until("it reads the call, and again while nothing is there", `${asked} >= 3`);
      await page.key("[", { code: "BracketLeft", keyCode: 219, modifiers: CTRL });
      await page.until("back", "document.querySelector('.hud-side-panel [data-page=toolCalls]') === null");
      const left = await page.evaluate(asked) as number;
      await pause(1_500);
      same(await page.evaluate(asked), left);
      // The same for one that goes with the whole panel.
      await press(page, ".pn-work-row");
      await page.until("it reads again", `${asked} >= ${left + 2}`);
      await page.key("Escape", { keyCode: 27 });
      await page.until("the panel closed", "document.querySelector('.hud-side-panel') === null");
      const closed = await page.evaluate(asked);
      await pause(1_500);
      same(await page.evaluate(asked), closed);
    }],
    ["the tool history window reads the older calls too, and stays when the card closes", async (page) => {
      // parity: P08-079, P08-081
      await open(page, { "shell.openWindow": NO_SHELL, "session.items": "({ before }) => ({ ok: true, value: { older: 0, items: [{ toolCallId: 'old', name: 'bash', status: 'succeeded', argsPreview: JSON.stringify({ title: 'Long ago', command: 'ls' }), startedAt: '2026-12-19T02:00:00Z' }].slice(0, before) } })" });
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('session/one', (next) => { state = next; })(); source.set('session/one', { ...state, session: { ...state.session, tools: { ...state.session.tools, older: 1 } } }); })()");
      await press(page, ".presence");
      await page.until("the work process", has(".pn-work"));
      await page.evaluate("[...document.querySelectorAll('.pn-header .pn-tool')].at(-2).click()");
      await page.until("the window", has('[data-window="toolHistory"]'));
      await page.until("it asked for what the topic leaves out", "__picky.source.sent.some(({ name, args }) => name === 'session.items' && args.list === 'tools' && args.before === 1)");
      await press(page, ".hud-card-close");
      await page.until("the card went", "document.querySelector('[data-card]') === null");
      same(await page.evaluate("document.querySelector('.hud-window') !== null"), true);
      await press(page, ".hud-window-close");
      await page.until("and the window", "document.querySelector('.hud-window') === null");
    }],
    ["the chip says how the pull request stands, and its popover is read while it is open", async (page) => {
      // parity: P01-214, P01-218, P01-219, P01-220, P02-001, P02-002, P02-003, P02-006, P02-007, P02-073, P02-075, P03-014, P03-015
      await open(page);
      same(await page.evaluate("[...document.querySelectorAll('.gh-chip [data-part]')].map((node) => node.dataset.part)"), ["changesRequested", "threads", "failing"]);
      same(await page.evaluate("document.querySelector('.cx-pull').getAttribute('aria-label')"), "PR #482 Fix the total of a cart with a discount, Changes requested, Unresolved conversations: 5, CI failing, New activity");
      same(await page.evaluate("document.querySelector('.gh-chip-dot') !== null"), true);
      await page.click(".cx-pull");
      await page.until("the popover", has(".gh-popover"));
      same((await box(page, ".gh-popover")).width, 320);
      // Asked once the popover is painted, so the user sees it a moment before the Host hears of it.
      await page.until("the Host reads it", "__picky.source.sent.some(({ name }) => name === 'github.openDetail')");
      same(await sent(page, "github.openDetail"), [{ sessionId: "one", repo: "acme/shop", number: 482 }]);
      await setGithub(page, { title: "A new title" }, { unread: false });
      await page.until("it follows the Host", "document.querySelector('.gh-name').textContent === 'A new title' && document.querySelector('.gh-chip-dot') === null");
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc closes it", "document.querySelector('.gh-popover') === null");
      await page.until("the Host stops reading it", "__picky.source.sent.filter(({ name }) => name === 'github.closeDetail').length === 1");
      same(await page.evaluate("document.querySelector('[data-card]') !== null"), true);
      await page.click(".cx-pull");
      await page.until("open", has(".gh-popover"));
      await page.evaluate("__picky.source.set('github', { watching: true, styles: [], sessions: {} })");
      await page.until("it goes with the pull request", "document.querySelector('.gh-popover') === null && document.querySelector('.cx-pull') === null");
    }],
    ["a merge asks first, sends the commit that was on screen, and not when another came", async (page) => {
      // parity: P02-023, P02-024, P02-025, P02-026, P02-027, P02-028, P02-033, P02-009
      await open(page);
      const ready = { mergeStateStatus: "CLEAN" as const, activity: null };
      await setGithub(page, ready);
      await page.click(".cx-pull");
      await page.until("the button", "document.querySelector('.gh-split.is-primary .gh-split-main')?.textContent === 'Squash and merge'");
      await tap(page, ".gh-status .gh-split-main");
      await page.until("the question", has(".gh-question"));
      ok((await texts(page, ".gh-question"))[0]!.includes("abcdef1"), "names the commit");
      same(await page.evaluate("[document.querySelector('.gh-status-button'), document.querySelector('.gh-manage'), document.querySelector('.gh-check input').checked]"), [null, null, true]);
      await setGithub(page, { ...ready, headSha: "9999999aaaaaaa" });
      await page.until("it no longer stands", "document.querySelector('.gh-question').innerText.includes('New commits arrived') && document.querySelectorAll('.gh-question .gh-pill').length === 1");
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc leaves the question, not the popover", "document.querySelector('.gh-question') === null && document.querySelector('.gh-popover')");
      same(await sent(page, "github.action"), []);
      // Return answers it.
      await page.evaluate("(() => { __picky.source.answer = (name) => (name === 'github.action' ? new Promise((resolve) => { globalThis.__done = () => resolve({ ok: true, value: { ok: true, message: 'The branch is in a fork.' } }); }) : { ok: true, value: null }); })()");
      await tap(page, ".gh-status .gh-split-main");
      await page.until("the button has the keyboard", "document.activeElement?.matches('.gh-question .is-primary')");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it is under way", "document.querySelector('.gh-working')?.innerText === 'Merging…' && document.querySelector('.gh-question') === null");
      same(await sent(page, "github.action"), [{ sessionId: "one", repo: "acme/shop", number: 482, kind: "merge", method: "squash", headSha: "9999999aaaaaaa", deleteBranch: true }]);
      await page.evaluate("globalThis.__done()");
      await page.until("what was left standing is said", "document.querySelector('.gh-popover').innerText.includes('The branch is in a fork.')");
    }],
    ["methods, updates and auto-merge are each a click or a question", async (page) => {
      // parity: P02-019, P02-030, P02-031, P02-032, P02-034, P02-035, P01-225, P01-227
      await open(page);
      await setGithub(page, { mergeStateStatus: "BEHIND", activity: null });
      await page.click(".cx-pull");
      await page.until("open", has(".gh-popover"));
      const actions = (): Promise<unknown[]> => page.evaluate("__picky.source.sent.filter(({ name }) => name === 'github.action').map(({ args: { kind, method, rebase, headSha } }) => [kind, method ?? rebase ?? null, headSha ?? null])");
      await tap(page, ".gh-status .gh-split-main");
      await page.until("the update ran at once", "__picky.source.sent.some(({ name }) => name === 'github.action')");
      await tap(page, ".gh-status .gh-split-menu");
      await page.until("its menu", has(".hud-menu-item"));
      await page.click(".hud-menu-item");
      await page.until("a rebase asks", "document.querySelector('.gh-question')?.innerText.includes('rewrites the commits')");
      await tap(page, ".gh-question .is-primary");
      await setGithub(page, { activity: null });
      await page.until("auto-merge is offered", "document.querySelector('.gh-status .gh-split-main')?.textContent === 'Turn on auto-merge'");
      await tap(page, ".gh-status .gh-split-menu");
      await page.until("its methods", "document.querySelectorAll('.hud-menu-item').length === 2");
      same(await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].map((node) => [node.innerText, node.getAttribute('aria-checked')])"), [["Merge commit", "false"], ["Squash and merge", "true"]]);
      await page.click(".hud-menu-item");
      await tap(page, ".gh-status .gh-split-main");
      await page.until("it asks with that method", "document.querySelector('.gh-question')?.innerText.includes('Method: Merge commit')");
      await answers(page, { "github.action": "() => ({ ok: true, value: { ok: false, message: 'Auto merge is not allowed' } })" });
      await tap(page, ".gh-question .is-primary");
      await page.until("GitHub's own words", "document.querySelector('.gh-failure')?.innerText.includes('Auto merge is not allowed')");
      await setGithub(page, { activity: null, autoMerge: { enabledBy: "kim" } });
      await page.until("on", "document.querySelector('.gh-status')?.innerText.includes('Turned on by @kim')");
      await tap(page, ".gh-status .gh-pill");
      await pause(50);
      same(await actions(), [["updateBranch", false, null], ["updateBranch", true, null], ["enableAutoMerge", "merge", "abcdef1234567"], ["disableAutoMerge", null, null]]);
    }],
    ["a note for every hand-off stops at 500 characters", async (page) => {
      // parity: P22-191
      await open(page, { "github.setAutoManage": "() => ({ ok: true, value: null })" });
      await setGithub(page, { autoManage: true });
      await page.click(".cx-pull");
      const field = `document.querySelector('.gh-note-field input')`;
      await page.until("the settings", has(".gh-settings"));
      await tap(page, ".gh-settings");
      await page.until("the note's field", field);
      await tap(page, ".gh-note-field input");
      // An emoji of two units does not fit behind 499 letters, and is not cut in half.
      await page.type(`${"n".repeat(499)}\u{1f600}`);
      await page.until("cut", `${field}.value === "n".repeat(499)`);
      await page.type("mm");
      await page.until("it was sent", "__picky.source.sent.some(({ name, args }) => name === 'github.setAutoManage' && args.note?.endsWith('m'))");
      same(((await sent(page, "github.setAutoManage")).at(-1) as { note: string }).note, `${"n".repeat(499)}m`);
    }],
    ["what is new goes to the Pickle with its style, another one, or words for this time only", async (page) => {
      // parity: P21-154, P02-042, P02-043, P02-044, P02-045, P02-046, P02-047
      await open(page);
      await setGithub(page, { note: "also e2e" });
      await page.click(".cx-pull");
      await page.until("the box", has('.gh-event[data-mode="manual"]'));
      await tap(page, ".gh-event .gh-split-main");
      const menu = async (label: string): Promise<void> => {
        await tap(page, ".gh-event .gh-split-menu");
        await page.until("the menu", has(".hud-menu-item"));
        await page.evaluate(`[...document.querySelectorAll('.hud-menu-item')].find((node) => node.innerText === ${JSON.stringify(label)}).click()`);
      };
      await menu("알아서 대응");
      await menu("Write one and hand over…");
      await page.until("the style's words to start from", "document.activeElement?.matches('.gh-compose textarea') && document.activeElement.value.startsWith('Ask the user')");
      ok((await texts(page, ".gh-compose"))[0]!.includes("added note is not sent"), "says that the note stays");
      const type = (value: string): Promise<void> => page.evaluate(`(() => { const node = document.querySelector('.gh-compose textarea'); node.value = ${value}; node.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
      await type("'x'.repeat(2001)");
      await page.until("too long", "document.querySelector('.gh-compose .is-primary').disabled && document.querySelector('.gh-compose .is-error')");
      await type("'  Only the lint job.  '");
      await page.until("fine", "!document.querySelector('.gh-compose .is-primary').disabled");
      await answers(page, { "github.handOff": `() => (${REFUSED})` });
      await tap(page, ".gh-compose .is-primary");
      await page.until("the refusal is where the button is", "document.querySelector('.gh-event .gh-failure')?.innerText.includes('The Host said no.') && document.querySelector('.gh-compose') === null");
      const on = { sessionId: "one", repo: "acme/shop", number: 482 };
      same(await sent(page, "github.handOff"), [on, { ...on, styleId: "act" }, { ...on, instruction: "Only the lint job." }]);
      await tap(page, ".gh-event .gh-buttons .gh-pill");
      await page.until("later folds it to a line", has('.gh-event[data-mode="collapsed"] .gh-split-main'));
    }],
    ["rows open and close, ask again, and lead to pages that may be opened", async (page) => {
      // parity: P02-014, P02-049, P02-051, P02-052, P02-055, P02-057, P02-059, P02-012, P01-221, P22-180, P23-223, P23-233
      await open(page);
      await page.evaluate("(() => { __picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url); })()");
      await page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(), { detail: undefined }))})`);
      await page.click(".cx-pull");
      await page.until("places for the rows", "document.querySelectorAll('.gh-placeholders > div').length === 6");
      await page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(), { detail: DETAIL }))})`);
      await page.until("the rows", "document.querySelectorAll('.gh-thread').length === 3");
      const isOpen = (): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.gh-row-head')].map((node) => node.getAttribute('aria-expanded'))");
      same(await isOpen(), ["false", "true", "true"]);
      same(await page.evaluate("document.querySelector('.gh-row-head').getAttribute('aria-label')"), "Reviews, Changes requested");
      await press(page, ".gh-row-head");
      await page.until("the reviewers", "document.querySelectorAll('.gh-reviewer').length === 3");
      await press(page, ".gh-compact");
      await page.until("asked again", "document.querySelector('.gh-reviewer').innerText.includes('Requested again')");
      await page.evaluate("(() => { document.querySelectorAll('.gh-thread')[0].click(); document.querySelectorAll('.gh-thread')[1].click(); document.querySelectorAll('button.gh-job')[1].click(); document.querySelector('.gh-footer .gh-link').click(); })()");
      // The second thread's address is not GitHub's, so the pull request opens instead.
      same(await page.evaluate("globalThis.__opened"), ["https://github.com/acme/shop/pull/482#discussion_r1", "https://github.com/acme/shop/pull/482", "https://ci.example.com/7", "https://github.com/acme/shop/pull/482"]);
      same((await sent(page, "github.dismissActivity")).length, 1);
    }],
    ["a tall popover scrolls only its middle, and one the account cannot see says so", async (page) => {
      // parity: P01-226, P02-008, P02-010, P02-011, P04-038
      await open(page, {}, { area: { width: 1400, height: 620 } });
      await setGithub(page, { autoManage: true });
      await page.until("the dock marks it", has('[data-row="one"] [data-mark="managing"]'));
      await tap(page, ".cx-pull");
      await page.until("it scrolls", "(() => { const node = document.querySelector('.gh-scroll'); return node && node.scrollHeight > node.clientHeight + 20; })()");
      const [popover, footer, header] = [await box(page, ".gh-popover"), await box(page, ".gh-footer"), await box(page, ".gh-header")];
      ok(popover.height <= 620 - 96 && header.y > popover.y && footer.y + footer.height < popover.y + popover.height, "the parts around the middle stay in sight");
      await setGithub(page, { unreadable: true });
      await page.until("nothing old is drawn", "document.querySelector('.gh-popover').innerText.includes(\"can't see this PR\") && document.querySelector('.gh-scroll, .gh-status, .gh-event') === null");
      same(await page.evaluate("document.querySelector('[data-mark=managing]')"), null);
    }],
    ["auto-management follows the Host, and a note is never lost", async (page) => {
      // parity: P01-222, P01-224, P02-061, P02-062, P02-063, P02-065, P02-066, P02-067, P02-068, P02-069, P02-070
      await open(page, { "shell.openWindow": NO_SHELL });
      await page.click(".cx-pull");
      await page.until("the switch", has(".gh-switch"));
      await tap(page, ".gh-switch");
      same(await page.evaluate("document.querySelector('.gh-switch').getAttribute('aria-checked')"), "false");
      await tap(page, ".gh-style");
      await page.until("the styles", has(".hud-menu-item"));
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[1].click()");
      await tap(page, ".gh-settings");
      await page.until("the note", has(".gh-note-field input"));
      await tap(page, ".gh-note-field input");
      await page.type(" run e2e ");
      await page.until("saved once typing stops", "__picky.source.sent.some(({ args }) => args.note === 'run e2e')");
      await page.type("too");
      await page.key("Escape", { keyCode: 27 });
      await page.until("closing saves the rest", "__picky.source.sent.some(({ args }) => args.note === 'run e2e too')");
      const on = { sessionId: "one", repo: "acme/shop", number: 482 };
      same((await sent(page, "github.setAutoManage")).slice(0, 2), [{ ...on, on: true }, { ...on, styleId: "act" }]);
      await setGithub(page, { autoManage: true, autoManagePaused: true });
      await answers(page, { "github.setAutoManage": `() => (${REFUSED})`, "shell.openWindow": NO_SHELL });
      await page.click(".cx-pull");
      await page.until("paused", has(".gh-paused"));
      await tap(page, ".gh-paused .gh-link");
      await page.until("a refusal is one line", "document.querySelector('.gh-manage').innerText.includes(\"Couldn't save the setting\")");
      await page.evaluate(`__picky.source.set("github", ${JSON.stringify({ ...github(), watching: false })})`);
      await page.until("off for all", "document.querySelector('.gh-switch').disabled && document.querySelector('.gh-style') === null && document.querySelector('.gh-event') === null");
      await tap(page, ".gh-off .gh-link");
      await page.until("it leads to Integrations", "__picky.source.sent.some(({ name, args }) => name === 'shell.openWindow' && args.window.page === 'integrations')");
    }],
    ["unlinking can be undone, and a refusal of that says why", async (page) => {
      // parity: P02-015, P05-191, P02-005, P03-034, P22-177
      await open(page, { "github.relink": `() => (${REFUSED})` });
      const unlink = async (): Promise<void> => {
        await page.click(".cx-pull");
        await page.until("open", has(".gh-more"));
        await tap(page, ".gh-more");
        await page.until("the menu", has(".hud-menu-item"));
        await page.click(".hud-menu-item");
      };
      await unlink();
      await page.until("the toast", has('.hud-toast[data-toast="pullRequestUnlinked"]'));
      same(await page.evaluate("document.querySelector('.gh-popover')"), null);
      await page.click(".hud-toast button");
      await page.until("why not", "document.querySelector('.hud-toast[data-toast=relinkFailed]')?.innerText.includes('The Host said no.')");
      await page.click(".cx-chevron");
      await page.until("the details", has(".cx-unlinked"));
      ok((await texts(page, ".cx-unlinked"))[0]!.startsWith("#470 Older try"), "what was unlinked before");
      await page.click(".cx-unlinked .gh-link");
      await page.until("the reason under the row", "document.querySelector('.cx-failure')?.innerText === \"Couldn't link it again. The Host said no.\"");
    }],
    ["the context line pushes, pulls, asks again, and opens its details and the tray", async (page) => {
      // parity: P06-001, P06-002, P23-238, P02-077, P02-078, P02-079, P02-080, P02-081, P02-082, P03-005, P03-006, P03-009, P03-011, P03-012, P03-017, P03-018, P03-024, P03-026, P03-027, P03-028, P03-031
      const summary = { kind: "summary", repositoryName: "shop", branchName: "feat/totals", hasUncommittedChanges: true, insertions: 12, deletions: 3, branchDiff: { insertions: 40, deletions: 8 }, aheadCount: 2, behindCount: 1, remoteWebURL: "https://github.com/acme/shop" };
      const table = {
        "repository.query": `({ query }) => ({ ok: true, value: { document: query.kind === 'summary' ? ${JSON.stringify(summary)} : { kind: query.kind }, fingerprint: 'f' } })`,
        "repository.remote": "({ action }) => ({ ok: true, value: { exitCode: action === 'push' ? 0 : 1, output: '' } })",
        "file.describe": "({ path }) => ({ ok: false, error: { code: 'notFound', message: path, uncertain: false } })",
        "shell.writeClipboard": NO_SHELL,
      };
      await open(page, table);
      await page.evaluate("(() => { __picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url); navigator.clipboard.writeText = async (text) => { globalThis.__copied = text; }; })()");
      await page.until("the counts", has(".cx-counts"));
      same(await page.evaluate("[...document.querySelectorAll('.cx-line > button')].map((node) => node.title.split('\\n').at(-1))"), ["Show workspace, Git, and links", "View uncommitted changes (15 lines changed)", "git push (2 ahead of upstream)", "git pull (1 behind upstream)", "PR #482 Fix the total of a cart with a discount, Changes requested, Unresolved conversations: 5, CI failing, New activity", "View changes and files", "Show workspace, Git, and links"]);
      const asked = "__picky.source.sent.filter(({ name, args }) => name === 'repository.query' && args.query.kind === 'summary').length";
      const before = await page.evaluate(asked) as number;
      await page.click(".cx-remote.is-push");
      await page.until("it was asked again", `${asked} === ${before + 1}`);
      await page.click(".cx-remote.is-pull");
      await page.until("a failure is told", "document.querySelector('.hud-toast')?.innerText.includes('Git pull failed')");
      await page.click(".cx-counts");
      same((await sent(page, "shell.openWindow")).at(-1), { window: { kind: "review", sessionId: "one", show: "uncommitted" } });
      await page.click('.cx-line [title="View changes and files"]');
      same((await sent(page, "shell.openWindow")).at(-1), { window: { kind: "review", sessionId: "one" } });
      await page.click(".cx-summary");
      await page.until("the details", has(".cx-details"));
      same(await texts(page, ".cx-details h3"), ["Workspace", "Git", "Links"]);
      same(await texts(page, ".cx-metrics"), ["+40 -8 ( +12 -3 )"]);
      await press(page, ".cx-branch-label");
      same((await sent(page, "shell.openWindow")).at(-1), { window: { kind: "review", sessionId: "one", show: "branch" } });
      await page.until("the details went", "document.querySelector('.cx-details') === null");
      await page.click(".cx-summary");
      await page.until("the details again", has(".cx-details"));
      await page.click(".cx-copy");
      await page.until("the path was copied", "globalThis.__copied === '/Users/me/shop' && document.querySelector('.cx-copy.is-copied')");
      await page.click(".cx-repository");
      same(await page.evaluate("globalThis.__opened"), ["https://github.com/acme/shop"]);
      same(await page.evaluate("[...document.querySelectorAll('.cx-badge:not(.cx-tray)')].map((node) => [node.dataset.kind, node.innerText.trim()])"), [["jira", "SHOP-12"], ["generic", ""]]);
      await page.click(".cx-tray");
      await page.until("the tray", has(".pn-tray"));
      same([(await box(page, ".pn-tray")).width, await page.evaluate("document.querySelectorAll('.pn-artifact').length")], [320, 4]);
      ok((await texts(page, '.pn-artifact[data-state="missing"]'))[0]!.includes("Missing (moved or deleted)"), "a report that is gone");
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc closes the tray alone", "document.querySelector('.pn-tray') === null && document.querySelector('.cx-details')");
    }],
    ["the list of what waits sends, edits and deletes, and says what went wrong once", async (page) => {
      // parity: P02-208, P03-159, P03-162, P03-163, P03-164, P03-166, P02-207, P22-119, P23-040
      await open(page);
      await page.until("it is open for what a stop held", has(".sm-panel"));
      const scroll = await page.evaluate("document.querySelector('.room-scroll').getBoundingClientRect().height");
      await page.click(".sm-line");
      await page.until("closed", "document.querySelector('.sm-panel') === null");
      same(await page.evaluate("document.querySelector('.room-scroll').getBoundingClientRect().height"), scroll);
      await page.click(".sm-line");
      await page.until("open", has(".sm-panel"));
      const [line, panel] = [await box(page, ".sm-line"), await box(page, ".sm-panel")];
      ok(panel.y + panel.height <= line.y && panel.height <= (await box(page, "[data-card]")).height * 0.4 + 1, "it floats above the line");
      const row = '[data-scheduled="d1"]';
      const height = (await box(page, row)).height;
      await page.move(await page.centre(row));
      await page.until("its buttons", `getComputedStyle(document.querySelector('${row} .sm-tools')).opacity === '1'`);
      same((await box(page, row)).height, height);
      await page.click(`${row} [aria-label="Delete"]`);
      await page.until("it asks in the row", has(".sm-confirm"));
      same(await sent(page, "session.scheduled.cancel"), []);
      await page.click(".sm-confirm .is-danger");
      await answers(page, { "session.queue.sendNow": "() => ({ ok: false, error: { code: 'heldInputImagesMissing', message: 'x', uncertain: false } })" });
      await press(page, '[data-scheduled="h1"] [aria-label="Send now"]');
      await page.until("the reason, once", "document.querySelector('.sm-failure')?.innerText.includes('screen images are gone') && document.querySelector('[data-scheduled=h1].has-failed')");
      await press(page, '[data-scheduled="q1"] [aria-label="Edit"]');
      await page.until("its words are in the composer", "document.querySelector('.composer-editor').value === '끝나면 배포해 줘'");
      same(await sent(page, "session.scheduled.cancel"), [{ sessionId: "one", scheduledId: "d1" }]);
      same(await sent(page, "session.queue.sendNow"), [{ sessionId: "one", itemId: "h1" }]);
    }],
    ["a folder that is gone can be made again or replaced, and an expired cache offers to compact", async (page) => {
      // parity: P03-174, P03-175, P03-176, P03-178, P02-119, P23-028, P23-029
      await open(page, { "session.send": "() => ({ ok: false, error: { code: 'workingDirectoryMissing', message: 'gone', uncertain: false } })", "folders.exist": "() => ({ ok: true, value: { exist: { '/Users/me/other': true, '/Users/me/lost': false } } })", "session.recoverFolder": `({ cwd }) => (cwd ? { ok: true, value: null } : ${REFUSED})` });
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, folders: { pinned: ['/Users/me/other'], recent: ['/Users/me/lost'], frequent: [] } }); })()");
      await page.click(".composer-editor");
      await page.type("go on");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the notice", has(".ab-notice.is-folder"));
      await page.click(".ab-buttons .q-btn:last-child");
      await page.until("the reason", "document.querySelector('.ab-notice .is-error')?.innerText === \"Couldn't continue: The Host said no.\"");
      await page.click(".ab-buttons .is-primary");
      await page.until("the folders", "document.querySelector('.hud-menu-item')?.innerText === 'Continue in other' && document.querySelectorAll('.hud-menu-item').length === 2");
      await page.click(".hud-menu-item");
      await page.until("it is gone", "document.querySelector('.ab-notice') === null");
      same(await sent(page, "session.recoverFolder"), [{ sessionId: "one" }, { sessionId: "one", cwd: "/Users/me/other" }]);
      const cache = "(status, lastSummary) => { const { source } = __picky; let state; source.subscribe('session/one', (next) => { state = next; })(); source.set('session/one', { ...state, session: { ...state.session, meta: { ...state.session.meta, status, lastSummary, contextUsage: { tokens: 130000, contextWindow: 200000, percent: 65 }, promptCache: { usedAt: '2026-12-20T01:00:00Z', expiresAt: '2026-12-20T02:00:00Z', freeCompaction: true } } } }); }";
      await page.evaluate(`(${cache})('completed', 'Done')`);
      await page.until("the offer", "document.querySelector('.ab-notice.is-cache')?.innerText.includes('130k')");
      const [strip, composer] = [await box(page, ".hud-card-above"), await box(page, ".room-composer")];
      ok(strip.y + strip.height <= composer.y + 0.5, "above the composer, over nothing of it");
      await page.evaluate("document.querySelector('.sm-line.is-open')?.click()");
      await tap(page, ".is-cache .is-primary");
      same(await sent(page, "session.compact"), [{ sessionId: "one" }]);
      await page.evaluate(`(${cache})('running', 'Compacting conversation')`);
      await page.until("it says so", "document.querySelector('.is-cache')?.innerText.includes('Compacting')");
      await page.evaluate(`(${cache})('completed', 'Done')`);
      await page.until("and is done", "document.querySelector('.is-cache') === null");
    }],
    ["a rewind's message comes back into the composer, and an undo is offered", async (page) => {
      // parity: P02-150, P03-177, P03-185, P03-192, P02-118
      await open(page, { "session.rewindTargets": "() => ({ ok: true, value: { targets: [{ entryId: 'e1', role: 'user', text: '합계를 확인해 줘', createdAt: '2026-12-20T02:00:00Z' }, { entryId: 'e2', role: 'assistant', text: '끝', createdAt: '2026-12-20T02:10:00Z' }] } })" });
      await page.evaluate(`(() => { const { source } = __picky; const before = source.answer; source.answer = (name, args) => { if (name !== 'session.rewind') return before(name, args); let state; source.subscribe('session/one', (next) => { state = next; })(); source.set('session/one', { ...state, session: { ...state.session, rewindUndo: { removedMessageCount: 1 } } }); source.set('draft/one', { text: '합계를 확인해 줘', attachments: [], replyTo: null, editorRevision: 9 }); return { ok: true, value: null }; }; })()`);
      await press(page, ".hdr-menu");
      await page.until("the menu", has(".menu-action"));
      await page.evaluate("[...document.querySelectorAll('.menu-action')].find((node) => node.innerText.startsWith('Rewind')).click()");
      await page.until("the sheet", has(".rewind-sheet [role=option], .rewind-sheet .rewind-row"));
      await page.evaluate("document.querySelector('.rewind-sheet [role=option], .rewind-sheet .rewind-row').click()");
      await page.evaluate("[...document.querySelectorAll('.rewind-sheet button')].at(-1).click()");
      await page.until("its words are back", "document.querySelector('.composer-editor').value === '합계를 확인해 줘'");
      await page.until("the way back", has(".rewind-undo"));
      same(await sent(page, "session.rewind"), [{ sessionId: "one", entryId: "e1" }]);
      same(await sent(page, "session.send"), []);
    }],
    ["the composer completes paths and commands, and lists the models", async (page) => {
      // parity: P02-143, P02-169, P02-174, P02-218, P03-124, P23-071
      await open(page, {
        "session.autocomplete.capabilities": "() => ({ ok: true, value: { triggerCharacters: ['@'] } })",
        "session.autocomplete.query": "() => ({ ok: true, value: { generation: 4, prefix: '@ca', items: [{ value: '@cart.ts', label: 'cart.ts' }] } })",
        "session.autocomplete.apply": "({ generation, prefix, item }) => ({ ok: true, value: { lines: ['see ' + item.value + ' '], cursorLine: 0, cursorCol: 13 } })",
        "session.slashCommands": "() => ({ ok: true, value: { commands: [{ name: 'deploy', description: 'Ship it', source: 'prompt' }] } })",
        "session.runtimeOptions": "() => ({ ok: true, value: { models: [{ provider: 'mock', id: 'gpt-6', name: 'GPT 6' }], thinkingLevels: ['low', 'high'] } })",
      });
      await page.click(".composer-editor");
      await page.type("see @ca");
      await page.until("a suggestion", "document.querySelector('.slash-row')?.innerText.includes('cart.ts')");
      await page.key("Tab", { keyCode: 9 });
      await page.until("taken", "document.querySelector('.composer-editor').value === 'see @cart.ts '");
      same(((await sent(page, "session.autocomplete.apply")) as Array<{ generation: number; prefix: string }>).map(({ generation, prefix }) => [generation, prefix]), [[4, "@ca"]]);
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("/dep");
      await page.until("a command", "document.querySelector('.slash-row')?.innerText.includes('deploy')");
      await page.click(".settings-chip");
      await page.until("the options were asked for", "__picky.source.sent.some(({ name }) => name === 'session.runtimeOptions')");
    }],
    ["a picture a tool read is shown from its bytes, and one that is gone says so", async (page) => {
      // parity: P01-183, P01-187, P01-188, P02-081
      await start(page, "panels");
      await answers(page, {
        "file.describe": "({ path }) => (path.includes('gone') ? { ok: false, error: { code: 'notFound', message: '', uncertain: false } } : { ok: true, value: { fileId: 'f', kind: 'image', mime: 'image/svg+xml', name: 'shot', path, size: 90 } })",
        "file.read": `({ offset }) => { const text = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200"/></svg>'); return { ok: true, value: offset === 0 ? { base64: text.slice(0, 40), size: 90, next: 30 } : { base64: text.slice(40), size: 90, next: null } }; }`,
        "shell.openFile": "() => ({ ok: false, error: { code: 'notFound', message: '', uncertain: false } })",
      });
      const image = (id: string, path: string): string => `{ id: '${id}', kind: 'system', createdAt: '2026-12-20T02:30:00Z', toolImage: { toolName: 'read', path: '${path}' } }`;
      await page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe('session/one', (next) => { state = next; })(); source.set('session/one', { ...state, session: { ...state.session, messages: { older: 0, items: [...state.session.messages.items, ${image("i1", "/Users/me/shot.svg")}, ${image("i2", "/Users/me/gone.png")}] } } }); })()`);
      await page.click('[data-row="one"]');
      await page.until("the picture", "document.querySelector('.tool-image-thumb img')?.src.startsWith('blob:') && document.querySelector('.tool-image-thumb img').naturalWidth === 300");
      await page.until("the one that is gone", has(".tool-image-missing"));
      await press(page, ".tool-image-thumb");
      await page.until("a file that cannot be opened is named", "document.querySelector('.hud-dialog')?.innerText.includes('/Users/me/shot.svg') && document.querySelector('.hud-dialog h2').innerText === 'File not found'");
    }],
    ["notices stand in the corner, and the alarm only while no dock rings", async (page) => {
      // parity: P04-133, P04-134, P04-138, P04-139, P04-140, P05-194, P05-195, P08-182, P19-004, P19-012, P22-207, P22-208
      await start(page, "notices", { lang: "en" });
      await answers(page, { "vault.resolveNotice": `() => (${REFUSED})`, "shell.openWindow": NO_SHELL });
      await page.until("two cards", "document.querySelectorAll('.hud-corner').length === 2");
      same(await sent(page, "vault.acknowledgeNotice"), [{ noticeId: "v1" }]);
      const service = await box(page, '[data-corner="service"]');
      same([service.y, service.x + service.width], [34, AREA.width - 34]);
      await page.evaluate("document.querySelector('[data-corner=vault] .pn-notice-buttons button').click()");
      await page.until("it says that the use goes ahead", has('[data-corner="vault"] .pn-notice-failure'));
      await page.evaluate("[...document.querySelectorAll('[data-corner=service] button')].at(-1).click()");
      same(await sent(page, "host.retry"), [{}]);
      const setService = (failure: string): Promise<unknown> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe('connection', (next) => { state = next; })(); source.set('connection', { ...state, service: { status: 'failed', failure: { message: '', restartAttempts: 0, ${failure} } } }); })()`);
      await setService("cause: 'otherHostRunning', holder: { lifetime: 'background', pid: 42 }");
      await page.until("another Picky is named", "document.querySelector('[data-corner=service]').innerText.includes('Another Picky is running background work')");
      await page.evaluate("[...document.querySelectorAll('[data-corner=service] button')].at(-1).click()");
      await page.until("it is asked first, and Return would decline", "document.querySelector('.hud-dialog') && document.activeElement?.innerText === 'Cancel'");
      same(await sent(page, "host.stopOther"), []);
      await page.evaluate("document.querySelector('.hud-dialog .is-danger').click()");
      same(await sent(page, "host.stopOther"), [{}]);
      await setService("cause: 'portInUse', port: 17631, portOwner: { pid: 7, name: 'Fiddler' }");
      await page.until("the program is named", "document.querySelector('[data-corner=service]').innerText.includes('Fiddler (PID 7)')");
      await press(page, "[data-corner=service] .pn-notice-dismiss");
      await page.until("closed, it leaves its place to the next", "document.querySelector('[data-corner=service]') === null && document.querySelector('[data-corner=vault]').getBoundingClientRect().y < 60");
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the dock is open", has(".dock.is-expanded"));
      same(await page.evaluate("[...document.querySelectorAll('[data-notice]')].map((node) => node.dataset.notice)"), ["alarm", "mail", "meeting"]);
      // The row stays while the pointer is over it, here or on another display: client-core has its time.
      await page.move(await page.centre('[data-notice="mail"]'));
      await page.until("it is held", "__picky.source.sent.some(({ name }) => name === 'arrival.hover')");
      await page.move(await page.centre(".dock-utilities"));
      await page.until("and let go", "__picky.source.sent.filter(({ name }) => name === 'arrival.hover').length === 2");
      const held = await sent(page, "arrival.hover") as { display: string; isOver: boolean }[];
      same([held.map(({ isOver }) => isOver), new Set(held.map(({ display }) => display)).size], [[true, false], 1]);
      await page.evaluate("document.querySelector('[data-notice=mail]').click()");
      same([await sent(page, "inbox.dismissArrival"), (await sent(page, "shell.openWindow"))[0]], [[{ itemId: "i2" }], { window: { kind: "hub", page: "inbox", itemId: "i2" } }]);
      await page.move(await page.centre('[data-notice="alarm"]'));
      await page.until("its buttons", has(".dock-alarm-buttons button"));
      await press(page, ".dock-alarm-buttons button");
      same(await sent(page, "alarm.snooze"), [{ alarmId: "al1", minutes: 5 }]);
      await press(page, ".dock-notch");
      await page.until("a card rings now", has('[data-corner="alarm"]'));
      const [first, second] = [await box(page, '[data-corner="alarm"]'), await box(page, '[data-corner="vault"]')];
      ok(second.y >= first.y + first.height, "the cards do not cover one another");
      await page.evaluate("[...document.querySelectorAll('[data-corner=alarm] button')].at(-1).click()");
      same(await sent(page, "alarm.dismiss"), [{ alarmId: "al1" }]);
    }],
    ["the notice for new mail is held over its cell and its name beside a horizontal dock, and is dismissed without opening the inbox", async (page) => {
      // parity: P22-207, P22-208
      await start(page, "notices");
      const hovers = async (): Promise<boolean[]> => (await sent(page, "arrival.hover") as Array<{ isOver: boolean }>).map(({ isOver }) => isOver);
      const dismiss = async (): Promise<void> => {
        same(await page.evaluate("(() => { const node = document.querySelector('.dock-mail-dismiss'); const { width, height } = node.getBoundingClientRect(); return [node.textContent, node.tabIndex, width, height]; })()"), ["Dismiss", -1, 1, 1]);
        await page.evaluate("document.querySelector('.dock-mail-dismiss').click()");
      };
      await dismiss();
      same([await sent(page, "inbox.dismissArrival"), await sent(page, "shell.openWindow")], [[{ itemId: "i2" }], []]);
      await page.evaluate("__picky.store.update({ position: { side: 'bottom', anchorPercent: 50 } })");
      const cell = ".dock-notice-cell[data-target=mail]";
      await page.until("the cell", has(cell));
      await page.move(await page.centre(cell));
      await page.until("held over the cell", "__picky.source.sent.filter(({ name }) => name === 'arrival.hover').length === 1");
      const name = ".dock-name-notice.is-button:not(.is-meeting)";
      await page.until("its name", has(name));
      // The rail grows for it.
      await pause(1_000);
      await page.move(await page.centre(name));
      await page.until("the pointer is on the name", `document.querySelector("${name}").hasAttribute("data-hover")`);
      await pause(1_000);
      same((await hovers()).at(-1), true);
      await page.move({ x: 5, y: 5 });
      await page.until("let go", "__picky.source.sent.filter(({ name }) => name === 'arrival.hover').at(-1).args.isOver === false");
      await dismiss();
      same([(await sent(page, "inbox.dismissArrival")).length, await sent(page, "shell.openWindow")], [2, []]);
    }],
    ["the meeting's row opens its card beside the dock, which keeps an open dock open", async (page) => {
      // parity: P04-016, P04-143, P08-127, P08-131, P08-128, P05-031
      await start(page, "notices");
      await page.move(await page.centre('[data-notice="meeting"]'));
      await page.until("the dock is open", has(".dock.is-expanded"));
      await page.click('[data-notice="meeting"]');
      await page.until("the card", has(".hud-meeting .pn-meeting"));
      await page.until("it is beside the open dock", "(() => { const [card, shell] = ['.hud-meeting', '.dock-shell'].map((name) => document.querySelector(name).getBoundingClientRect()); return Math.abs(card.right + 10 - shell.left) < 1 && Math.abs(card.top - shell.top) < 1; })()");
      ok(await page.evaluate("!document.querySelector('.hud-meeting').contains(document.activeElement)"), "it leaves the keyboard where it is");
      const card = await box(page, ".hud-meeting");
      await page.move({ x: card.x + 40, y: card.y + 30 });
      await pause(600);
      same(await page.evaluate("document.querySelector('.dock').classList.contains('is-expanded')"), true);
      await page.move({ x: 5, y: 5 });
      await page.until("the dock closed, and the card followed", "(() => { const [card, shell] = ['.hud-meeting', '.dock-shell'].map((name) => document.querySelector(name).getBoundingClientRect()); return shell.width === 36 && Math.abs(card.right + 10 - shell.left) < 1; })()");
      const small = await box(page, ".hud-meeting");
      await page.move({ x: small.x + 40, y: small.y + 30 });
      await pause(500);
      same(await page.evaluate("document.querySelector('.dock').classList.contains('is-expanded')"), false);
      await press(page, ".dock-notch");
      await page.until("it goes with the dock", "document.querySelector('.hud-meeting') === null");
      await press(page, ".dock-minimized");
      await page.until("and comes back", has(".hud-meeting"));
      same(await texts(page, ".pn-meeting-heading h2"), ["가격 협의"]);
    }],
    ["a meeting about to start asks in the dock, and its answers go to the Host", async (page) => {
      // parity: P04-146, P04-150, P04-151, P04-157, P04-158, P04-160, P08-134, P08-136, P17-120, P22-200
      await start(page, "meeting");
      await answers(page, { "meeting.startRecording": "() => ({ ok: false, error: { code: 'meetingNoWorker', message: 'Nothing here records.', uncertain: false } })", "meetingDesk.problem": NO_SHELL });
      const row = '[data-notice="meeting"]';
      near((await box(page, row)).height, 38, 0.5, "two lines where a Pickle has one");
      await page.move(await page.centre('[data-row="one"]'));
      await page.until("the dock is open", has(".dock.is-expanded"));
      same((await texts(page, `${row} .dock-detail`))[0], "Prepare a briefing? \u00b7 in 6 min");
      await page.move(await page.centre(row));
      await page.until("its buttons", "document.querySelectorAll('.is-meeting-buttons button').length === 3");
      const fits = "(() => { const row = document.querySelector('.is-meeting-buttons'); return row.scrollWidth <= row.clientWidth; })()";
      await page.until("they fit", fits);
      same(await page.evaluate("[...document.querySelectorAll('.is-meeting-buttons button')].map((node) => node.title)"), ["Prepare Briefing", "Don't Record", "Record"]);
      await press(page, ".is-meeting-buttons button");
      same((await sent(page, "meeting.writeBriefing") as Array<{ meetingId: string }>).map(({ meetingId }) => meetingId), ["m"]);
      await page.evaluate("[...document.querySelectorAll('.is-meeting-buttons button')].at(-1).click()");
      await page.until("why nothing records", "document.querySelector('.hud-toast')?.innerText.includes('Nothing here records.')");
      same(await sent(page, "meeting.startRecording"), [{ meetingId: "m" }]);
      same(await sent(page, "meetingDesk.problem"), [{ meetingId: "m", text: "Nothing here records." }]);
      await press(page, ".dock-meeting-open");
      await page.until("its card", has(".hud-meeting"));
      // A briefing is read for the card without marking its item as opened.
      await answers(page, { "mailbox.item": "() => ({ ok: true, value: { id: 'brief', body: 'Bring the price list.', attachments: [] } })" });
      await page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(meeting({ status: "planned", briefingItemId: "brief", event: { ...meeting().event!, start: minute(6) } })))})`);
      await page.until("the briefing", "document.querySelector('.hud-meeting')?.innerText.includes('Bring the price list.')");
      same([await sent(page, "mailbox.item"), await sent(page, "inbox.markOpened")], [[{ itemId: "brief" }], []]);
      await page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(meeting({ status: "planned", autoRecord: true, event: { ...meeting().event!, start: minute(66) } })))})`);
      await page.evaluate("[...document.querySelectorAll('.hud-meeting .pn-card-button')].find((node) => node.innerText === \"Don't Record\").click()");
      await page.until("row and card go", `document.querySelector('.hud-meeting') === null && document.querySelector('${row}') === null`);
      same(await sent(page, "meeting.setAutoRecord"), [{ meetingId: "m", on: false }]);
    }],
    ["a finished meeting comes to the dock, is read on its card, and hands its actions over from a sheet", async (page) => {
      // parity: P08-150, P08-175, P17-128, P17-145, P17-148
      await start(page, "meeting");
      await answers(page, { "shell.chooseFolder": "() => ({ ok: true, value: { path: '/Users/me/other' } })", "main.send": "() => ({ ok: true, value: { contextId: 'c' } })", "repository.query": "({ cwd }) => (cwd === '/gone' ? { ok: false, error: { code: 'folderMissing', message: 'gone', uncertain: false } } : { ok: true, value: { document: {} } })" });
      await page.evaluate("(() => { let dock; __picky.source.subscribe('dock', (state) => { dock = state; })(); __picky.source.set('dock', { ...dock, folders: { pinned: ['/gone'], recent: ['/Users/me/there'], frequent: [] } }); })()");
      const show = (...items: Array<ReturnType<typeof meeting>>): Promise<void> => page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(...items))})`);
      await show(meetingDetail());
      await page.until("notes that were there before stay away", "document.querySelector('[data-notice=meeting]') === null");
      await show(meeting({ status: "summarizing" }));
      await page.until("they are being written", "document.querySelector('[data-notice=meeting]')?.title.includes('Summarizing')");
      await show(meetingDetail());
      await page.until("they are ready", "document.querySelector('[data-notice=meeting]')?.dataset.tone === 'success'");
      same(await sent(page, "meeting.markNotesRead"), []);
      await page.click('[data-notice="meeting"]');
      await page.until("the card", "document.querySelector('.hud-meeting')?.innerText.includes('가격표를 먼저 보내요')");
      same(await sent(page, "meeting.markNotesRead"), [{ meetingId: "m" }]);
      await show({ ...meetingDetail(), notesUnread: false });
      await pause(100);
      same(await page.evaluate("[document.querySelector('.hud-meeting') !== null, document.querySelector('[data-notice=meeting]') !== null]"), [true, true]);
      await page.click(".hud-meeting input, .hud-meeting textarea");
      await page.type("언제까지야?");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the question", "__picky.source.sent.some(({ name }) => name === 'main.send')");
      same(await sent(page, "main.send"), [{ text: "언제까지야?", meeting: { id: "m", title: "가격 협의" } }]);
      await page.evaluate("[...document.querySelectorAll('.hud-meeting .pn-card-button')].find((node) => /Pickle/.test(node.innerText)).click()");
      await page.until("the sheet", "document.querySelector('.hud-handoff') && document.querySelector('.hud-handoff').style.visibility !== 'hidden'");
      const [card, sheet] = [await box(page, ".hud-meeting"), await box(page, ".hud-handoff")];
      ok(sheet.x + sheet.width <= card.x, "toward the middle of the screen");
      same(await page.evaluate("[...document.querySelectorAll('.hud-handoff [role=checkbox]')].map((node) => node.getAttribute('aria-checked'))"), ["true", "false"]);
      ok((await texts(page, ".pn-handoff-folder button"))[0]!.includes("there"), "the first folder that is still there");
      await page.click(".pn-handoff-folder button");
      await page.until("the folder", "document.querySelector('.pn-handoff-folder').innerText.includes('/Users/me/other')");
      await page.evaluate("[...document.querySelectorAll('.hud-handoff .pn-card-button')].at(-1).click()");
      await page.until("it went", "document.querySelector('.hud-handoff') === null");
      same(await sent(page, "meeting.handOff"), [{ meetingId: "m", numbers: [1], mode: "group", cwd: "/Users/me/other" }]);
      await page.evaluate("document.querySelector('.pn-meeting-close').click()");
      await page.until("read, it leaves the dock with its card", "document.querySelector('[data-notice=meeting]') === null");
    }],
    ["a call is asked about on the dock and on its card, and a no takes both away", async (page) => {
      // parity: P08-139, P17-139
      await start(page, "conversation");
      await answers(page, { "meeting.startRecording": "() => ({ ok: true, value: { meeting: { meetingId: 'new' } } })" });
      const call = (value: object | null): Promise<void> => page.evaluate(`__picky.source.set("meetingLive", ${JSON.stringify({ canRecord: true, live: null, groqFinishedMs: {}, call: value })})`);
      await call({ id: "z1", appName: "Zoom" });
      await page.until("the row", "document.querySelector('[data-notice=meeting]')?.title.includes('Zoom call')");
      await press(page, ".dock-meeting-open");
      await page.until("the card", "document.querySelector('.hud-meeting')?.innerText.includes('Record this call?')");
      await call(null);
      await page.until("the call ended", "document.querySelector('.hud-meeting') === null && document.querySelector('[data-notice=meeting]') === null");
      await call({ id: "z2", appName: "Zoom" });
      await page.until("another call", has("[data-notice=meeting]"));
      await press(page, ".dock-meeting-open");
      await page.until("its card", has(".hud-meeting"));
      await page.evaluate("[...document.querySelectorAll('.hud-meeting .pn-card-button')].at(-1).click()");
      await page.until("it records", "__picky.source.sent.some(({ name }) => name === 'meeting.startRecording')");
      same(await sent(page, "meeting.startRecording"), [{ title: "Zoom call" }]);
      await press(page, ".dock-meeting-open");
      await page.until("the call's card again", "document.querySelector('.hud-meeting')?.innerText.includes('Record this call?')");
      await page.evaluate("[...document.querySelectorAll('.hud-meeting .pn-card-button')].at(-2).click()");
      await page.until("a no", "document.querySelector('.hud-meeting') === null && document.querySelector('[data-notice=meeting]') === null");
    }],
    ["the recording's card takes a memo at its clock, pauses and ends it; the New menu starts one or opens it", async (page) => {
      // parity: P17-133, P17-134, P08-124, P08-126
      await start(page, "conversation");
      await answers(page, {});
      const click = (selector: string, nth = 0): Promise<void> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].at(${nth}).click()`);
      await click(".dock-utility.is-new");
      await page.until("the menu", has(".hud-new-meeting"));
      same(await texts(page, ".hud-new-meeting"), ["Record Meeting"]);
      await click(".hud-new-meeting");
      same(await sent(page, "meeting.startRecording"), [{}]);
      await page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(meeting()))})`);
      await page.evaluate(`__picky.source.set("meetingLive", ${JSON.stringify({ canRecord: true, live: LIVE, groqFinishedMs: {}, call: null })})`);
      await page.until("the row", has("[data-notice=meeting]"));
      await click(".dock-utility.is-new");
      await page.until("the menu again", has(".hud-new-meeting"));
      same(await texts(page, ".hud-new-meeting"), ["Open Recording 23:41"]);
      await click(".hud-new-meeting");
      await page.until("its card", "document.querySelector('.hud-meeting')?.innerText.includes('오늘 안에 보내 드릴게요')");
      // Only the card itself takes the mouse, not a margin around it, and it takes no keyboard: the user types in the call's app.
      await page.until("its box was told to the shell", "(() => { const box = document.querySelector('.hud-meeting').getBoundingClientRect(); return __picky.shell.hitShapes.rects.some((rect) => ['x', 'y', 'width', 'height'].every((side) => Math.abs(rect[side] - box[side]) < 0.5)); })()");
      same(await page.evaluate("document.querySelector('.hud-meeting').contains(document.activeElement)"), false);
      await page.click(".hud-meeting input");
      await page.type("VAT");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the memo", "__picky.source.sent.some(({ name }) => name === 'meeting.addMemo')");
      same(await sent(page, "meeting.addMemo"), [{ meetingId: "m", text: "VAT", atMs: 1_421_000 }]);
      await click(".hud-meeting .pn-card-button", -2);
      await click(".hud-meeting .pn-card-button", -1);
      same([await sent(page, "meeting.pauseRecording"), await sent(page, "meeting.stopRecording")], [[{ meetingId: "m" }], [{ meetingId: "m" }]]);
      // The card belongs to one display: from another it leaves this one, and this dock's row brings it back.
      await page.evaluate("__picky.source.command('meetingDesk.openCard', { meetingId: 'm', display: 'elsewhere' })");
      await page.until("it moved away", "document.querySelector('.hud-meeting') === null");
      await press(page, ".dock-meeting-open");
      await page.until("it is back", has(".hud-meeting"));
      await press(page, ".dock-meeting-open");
      await page.until("the same row closes it", "document.querySelector('.hud-meeting') === null");
    }],
    ["a failed meeting's row opens the Hub and is done with, and a later success still comes back", async (page) => {
      // parity: P17-129
      await start(page, "conversation");
      await answers(page, {});
      const show = (item: ReturnType<typeof meeting>): Promise<void> => page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(item))})`);
      await show(meeting());
      await show(meeting({ status: "failed" }));
      await page.until("the failure", "document.querySelector('[data-notice=meeting]')?.dataset.tone === 'warning'");
      await press(page, ".dock-meeting-open");
      await page.until("it is done with", "document.querySelector('[data-notice=meeting]') === null");
      same(await sent(page, "shell.openWindow"), [{ window: { kind: "hub", page: "meetings", itemId: "m" } }]);
      same(await page.evaluate("document.querySelector('.hud-meeting')"), null);
      await show(meeting({ status: "summarizing" }));
      await show(meetingDetail());
      await page.until("its notes", "document.querySelector('[data-notice=meeting]')?.dataset.tone === 'success'");
    }],
    ["the dock is drawn again only when the meeting's row says something else", async (page) => {
      // parity: P17-132
      await start(page, "conversation");
      const live = (more: object = {}): Promise<void> => page.evaluate(`__picky.source.set("meetingLive", ${JSON.stringify({ canRecord: true, live: { ...LIVE, ...more }, groqFinishedMs: {}, call: null })})`);
      await page.evaluate(`__picky.source.set("meetings", ${JSON.stringify(meetingsState(meeting()))})`);
      await live();
      await page.until("the row", has("[data-notice=meeting]"));
      await pause(400);
      await page.evaluate("(() => { globalThis.__drawn = 0; new MutationObserver((list) => { __drawn += list.length; }).observe(document.querySelector('.dock'), { subtree: true, childList: true, characterData: true, attributes: true }); })()");
      await live({ lines: [{ id: "0", text: "an older line", isFinal: true }, ...LIVE.lines] });
      await pause(200);
      same(await page.evaluate("__drawn"), 0);
      await live({ elapsed: LIVE.elapsed + 1 });
      await page.until("the clock moved", "__drawn > 0");
    }],
    ["archived Pickles come back, go for good with a second click, or all at once after a question", async (page) => {
      // parity: P03-193, P03-195, P03-196, P03-198, P05-120
      await start(page, "conversation");
      await answers(page, { "archive.list": "() => ({ ok: true, value: { version: 1, next: null, rows: ['Old', 'Older'].map((title, index) => ({ id: 'x' + index, title, titleOrigin: 'user', status: 'completed', cwd: '/Users/me/shop', createdAt: '2026-01-01T00:00:00Z' })) } })", "session.delete": `() => (${REFUSED})`, "archive.deleteAll": "() => ({ ok: true, value: { deleted: 2, failed: [] } })" });
      await page.click(".dock-utilities .is-archive");
      await page.until("the rows", "document.querySelectorAll('.pn-archived li').length === 2");
      same((await box(page, ".hud-archived-layer")).width, 380);
      const second = "document.querySelector('.pn-archived li').querySelectorAll('button')[1]";
      await page.evaluate(`${second}.click()`);
      await page.until("it asks again", `${second}.hasAttribute('data-armed')`);
      same(await sent(page, "session.delete"), []);
      await page.evaluate(`${second}.click()`);
      await page.until("it stays, and why", "document.querySelector('.pn-archived-failure')?.innerText.includes('The Host said no.')");
      await page.evaluate("document.querySelector('.pn-archived li button').click()");
      same(await sent(page, "session.restore"), [{ sessionId: "x0" }]);
      await press(page, ".pn-archived-all");
      await page.until("a question", has("dialog[open]"));
      await page.until("which takes the mouse", "(() => { const box = document.querySelector('dialog[open]').getBoundingClientRect(); return __picky.shell.hitShapes.rects.some(({ x, width }) => x === box.x && width === box.width); })()");
      await page.evaluate("[...document.querySelectorAll('dialog[open] button')].at(-1).click()");
      await page.until("all of them", "__picky.source.sent.some(({ name }) => name === 'archive.deleteAll')");
    }],
    ["the New popover starts in a new worktree or in any other folder", async (page) => {
      // parity: P05-155, P05-156, P05-162, P05-163, P04-112
      await start(page, "conversation");
      await answers(page, { "repository.query": "({ cwd }) => ({ ok: true, value: { document: { kind: 'probe', isGitRepository: true, root: '/Users/me/shop' }, fingerprint: 'f' } })", "shell.chooseFolder": "() => ({ ok: true, value: { path: '/Users/me/new' } })", "pickle.create": `() => (${REFUSED})` });
      await page.click(".dock-utilities .is-new");
      await page.until("only the top of a checkout has the button", "document.querySelectorAll('[data-worktree]').length === 1 && document.querySelector('[data-worktree]').closest('.hud-folder').title === '/Users/me/shop'");
      await press(page, "[data-worktree]");
      await page.until("a failure is told", "document.querySelector('.hud-toast')?.innerText.includes('The Host said no.')");
      await page.click(".dock-utilities .is-new");
      await page.until("open", has(".hud-popover"));
      await page.evaluate("[...document.querySelectorAll('.hud-text-button')].find((node) => node.innerText.startsWith('Choose Folder')).click()");
      await page.until("both were sent", "__picky.source.sent.filter(({ name }) => name === 'pickle.create').length === 2");
      same(((await sent(page, "pickle.create")) as Array<{ cwd: string; newWorktree?: boolean }>).map(({ cwd, newWorktree }) => [cwd, newWorktree ?? false]), [["/Users/me/shop", true], ["/Users/me/new", false]]);
    }],
    ["a worktree being made has a row of its own until its Pickle is there, or for five seconds when it failed", async (page) => {
      // parity: P04-115, P04-116, P04-117, P04-118, P05-157, P21-111
      await start(page, "conversation");
      await page.evaluate("(() => { __picky.source.answer = (name, args) => (name === 'repository.query' ? { ok: true, value: { document: { kind: 'probe', isGitRepository: true, root: '/Users/me/shop' }, fingerprint: 'f' } } : name === 'pickle.create' ? new Promise((resolve) => { globalThis.__made = resolve; }) : { ok: true, value: null }); })()");
      const make = async (): Promise<void> => {
        await page.move(await page.centre('[data-group="group"]'));
        await page.until("the dock is open", has(".dock.is-expanded"));
        await tap(page, '[data-group="group"] .dock-mini-button');
        await page.until("a checkout", has("[data-worktree]"));
        await press(page, "[data-worktree]");
        await page.until("its row", has(".dock-worktree"));
      };
      const before = (await box(page, ".dock")).height;
      await make();
      same(await page.evaluate("document.querySelector('.dock-worktree').closest('[data-entry]').dataset.entry"), "group:group");
      same((await box(page, ".dock")).height > before, true);
      same(await page.evaluate("[document.querySelector('.dock-worktree').getAttribute('aria-label'), document.querySelector('.dock-worktree-time')]"), ["Creating a worktree for shop", null]);
      await page.move({ x: 5, y: 5 });
      await page.until("it counts from the third second", "document.querySelector('.dock-worktree-time')?.innerText.startsWith('0:0')");
      await page.evaluate(`globalThis.__made(${REFUSED})`);
      await page.until("it failed", "document.querySelector('.dock-worktree.has-failed')?.innerText.includes('Creation failed')");
      await page.until("and goes", "document.querySelector('.dock-worktree') === null", 7_000);
      await make();
      const [, second] = (await sent(page, "pickle.create")) as Array<{ sessionId: string; dockGroupId: string }>;
      same(second!.dockGroupId, "group");
      await page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, rows: { ...state.rows, ${JSON.stringify(second!.sessionId)}: { ...state.rows.one, id: ${JSON.stringify(second!.sessionId)}, title: 'New' } }, entries: [...state.entries, { kind: 'session', id: ${JSON.stringify(second!.sessionId)} }] }); })()`);
      await page.until("the Pickle takes its place, and its card opens", `document.querySelector('.dock-worktree') === null && document.querySelector('[data-card]')?.dataset.card === ${JSON.stringify(second!.sessionId)}`);
    }],
    ["a new group takes a name, a color and members in dock order", async (page) => {
      // parity: P04-078, P04-080, P04-082, P04-083, P05-152, P05-160, P05-166
      await start(page, "conversation");
      await answers(page, {});
      await page.click(".dock-utilities .is-new");
      await page.until("the folders", has(".hud-popover .hud-folder"));
      same(await texts(page, ".hud-popover h3"), ["Pinned", "Frequent", "Recent"]);
      await press(page, '.hud-folder [title="Remove from recent folders"]');
      same(await sent(page, "folders.removeRecent"), [{ cwd: "/Users/me/notes" }]);
      const creator = async (): Promise<void> => {
        await page.evaluate("[...document.querySelectorAll('.hud-text-button')].at(-1).click()");
        await page.until("the form", "document.activeElement?.matches('.hud-popover .hud-field')");
      };
      await creator();
      same(await page.evaluate("[document.querySelectorAll('.hud-member').length, document.querySelector('.hud-popover .is-primary').disabled, document.querySelector('.hud-popover').getBoundingClientRect().width]"), [4, true, 286]);
      await page.evaluate("document.querySelector('.hud-popover .hud-dialog-buttons button').click()");
      await page.until("back to the folders", has(".hud-popover .hud-folder"));
      await creator();
      await page.type(" Release ");
      await page.evaluate("(() => { const members = document.querySelectorAll('.hud-member'); members[3].click(); members[0].click(); })()");
      await page.until("both are ticked", "document.querySelectorAll('.hud-member[aria-checked=true]').length === 2");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it was sent", "__picky.source.sent.some(({ name }) => name === 'dock.createGroup')");
      const [made] = (await sent(page, "dock.createGroup")) as Array<{ name: string; memberIds: string[] }>;
      same([made!.name, made!.memberIds], ["Release", ["one", "four"]]);
    }],
    ["what cannot be archived or stopped says why, with the Host's words to copy, and a later toast takes the place", async (page) => {
      // parity: P05-059, P05-060, P05-188, P05-192, P02-153
      await open(page, { "session.archive": "({ sessionId }) => (sessionId === 'x' ? { ok: true, value: null } : { ok: false, error: { code: 'blocked_cleanup', message: 'owner gone', uncertain: false } })", "shell.writeClipboard": "({ text }) => { globalThis.__copied = text; return { ok: true, value: null }; }" });
      await press(page, ".hdr-archive");
      await page.until("the reason", "document.querySelector('.hud-dialog')?.innerText.includes('Copy Error Details')");
      await page.evaluate("[...document.querySelectorAll('.hud-dialog button')].find((node) => node.innerText === 'Copy Error Details').click()");
      await page.until("copied and closed", "globalThis.__copied === 'owner gone' && document.querySelector('.hud-dialog') === null");
      same(await page.evaluate("document.querySelector('[data-card]') !== null"), true);
      await answers(page, { "folders.pin": `() => (${REFUSED})` });
      await press(page, ".hdr-archive");
      await page.until("undo is offered", has('.hud-toast[data-toast="archived"]'));
      await page.click(".dock-utilities .is-new");
      await page.until("a folder", has(".hud-popover"));
      await page.evaluate("__picky.source.set('dock', (() => { let state; __picky.source.subscribe('dock', (next) => { state = next; })(); return { ...state, folders: { pinned: [], recent: ['/a/b'], frequent: [] } }; })())");
      await page.until("its pin", has('.hud-folder [title="Pin folder"]'));
      await press(page, '.hud-folder [title="Pin folder"]');
      await page.until("one toast at a time", "document.querySelectorAll('.hud-toast').length === 1 && document.querySelector('.hud-toast[data-toast=error]')?.innerText.includes('The Host said no.')");
      await page.key("Escape", { keyCode: 27 });
      await page.click('[data-row="one"]');
      await page.until("the card", has("[data-card=one] .composer-editor"));
      await page.evaluate("__picky.source.set('ui', { selectedSessionId: null, armedTarget: { sessionId: 'one', sticky: true, revision: 4 }, cardRequest: null, notices: [] })");
      await page.until("arming puts the card away", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("it says where the next words go", "document.querySelector('.ab-armed')?.innerText.includes('goes to this Pickle')");
      await press(page, ".ab-armed button");
      same(await sent(page, "ui.toggleArmed"), [{ sessionId: "one", sticky: true }]);
    }],
    ["the folder's state is drawn from the last answer and asked again as the Pickle moves on", async (page) => {
      // parity: P23-239, P03-003, P03-004, P03-019, P03-020, P03-022, P03-023, P02-074
      const table = { "repository.query": "({ query }) => ({ ok: true, value: { document: query.kind === 'summary' ? { kind: 'summary', repositoryName: 'a-repository-with-a-long-name', branchName: 'feat/a-branch-with-a-very-long-name-that-does-not-fit', hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: 0, behindCount: 0, remoteWebURL: 'https://github.com/acme/shop' } : { kind: 'pullRequest', pullRequest: { number: 7, title: 'Found', url: 'https://github.com/acme/shop/pull/7', state: 'draft' } }, fingerprint: 'f' } })" };
      await start(page, "panels");
      await answers(page, table);
      await page.evaluate("(() => { __picky.source.set('github', { watching: true, styles: [], sessions: {} }); __picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url); })()");
      await page.click('[data-row="one"]');
      await page.until("the branch's own pull request", "document.querySelector('.cx-pull')?.innerText.replace(/\\s+/g, ' ').trim() === '#7 Draft'");
      await page.click(".cx-pull");
      same(await page.evaluate("[globalThis.__opened, document.querySelector('.gh-popover')]"), [["https://github.com/acme/shop/pull/7"], null]);
      const [folder, line] = [await box(page, ".cx-folder"), await box(page, ".cx-summary")];
      ok(folder.width <= line.width * 0.35 + 1, "the folder leaves the room to the branch");
      same(await page.evaluate("document.querySelector('.cx-summary > svg')"), null);
      const asked = "__picky.source.sent.filter(({ name }) => name === 'repository.query').map(({ args }) => args.query.kind)";
      const first = await page.evaluate(asked) as string[];
      await page.click(".cx-chevron");
      await page.until("the details", has(".cx-details"));
      await page.key("Escape", { keyCode: 27 });
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      // Every frame of the next opening has the line.
      await page.evaluate("(() => { globalThis.__lines = []; const look = () => { const node = document.querySelector('[data-card] .cx-line'); if (node) globalThis.__lines.push(node.innerText.includes('feat/a-branch')); if (globalThis.__lines.length < 5) requestAnimationFrame(look); }; requestAnimationFrame(look); })()");
      await page.click('[data-row="one"]');
      await page.until("five frames", "globalThis.__lines.length === 5");
      same(await page.evaluate("globalThis.__lines.includes(false)"), false);
      same(await page.evaluate(asked), first);
      await pause(5_100);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('session/one', (next) => { state = next; })(); source.set('session/one', { ...state, session: { ...state.session, meta: { ...state.session.meta, updatedAt: '2026-12-20T03:00:00Z' } } }); })()");
      await page.until("the folder is asked again, GitHub is not", `JSON.stringify(${asked}) === JSON.stringify([...${JSON.stringify(first)}, 'summary'])`);
    }],
    ["everything around the card takes the mouse and lights up under the pointer; nothing else does", async (page) => {
      // parity: P05-020, P05-206
      await open(page);
      await press(page, ".by-button.is-report");
      await page.until("the report", has(".hud-side-panel .pn-tool"));
      const panel = await box(page, ".hud-side-panel");
      await page.until("its box was told to the shell", `__picky.shell.hitShapes.rects.some(({ x, y, width, radius }) => x === ${panel.x} && y === ${panel.y} && width === ${panel.width} && radius === 14)`);
      await page.move(await page.centre(".pn-header .pn-tool"));
      await page.until("the button lights up", has(".pn-header .pn-tool[data-hover]"));
      await page.move({ x: panel.x - 30, y: panel.y + 40 });
      await page.until("and goes out", "document.querySelector('.pn-tool[data-hover]') === null");
      same(await page.evaluate(`document.elementFromPoint(${panel.x - 30}, ${panel.y + 40}).closest('.hud-side-panel, .hud-card, .dock')`), null);
      // The conversation keeps its width: no scroll bar takes any of it.
      same(await page.evaluate("(() => { const node = document.querySelector('.room-scroll'); return node.offsetWidth - node.clientWidth; })()"), 0);
      same(await page.evaluate("[...document.fonts].every((face) => face.status === 'loaded')"), true);
    }],
  ]);
} finally {
  await site.close();
}
