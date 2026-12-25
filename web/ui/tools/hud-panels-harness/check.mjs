#!/usr/bin/env node
/** Works the HUD's panels in headless Chrome like a person would. `pnpm --dir web/ui run check:hud-panels [part of a name]`. */
import assert from "node:assert/strict";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const checks = [];
const check = (name, query, run, size = [600, 640]) => checks.push({ name, query, run, size });
const [ALT, CTRL, SHIFT] = [1, 2, 8];
const calls = (page, name) => page.evaluate(`harness.calls.filter(([name]) => name === ${JSON.stringify(name)}).map(([, ...values]) => values)`);
const text = (page, selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent)`);
const button = (page, label, within = "#root") => page.evaluate(`(() => { for (const node of document.querySelectorAll("[data-target]")) node.removeAttribute("data-target"); const found = [...document.querySelector(${JSON.stringify(within)}).querySelectorAll("button")].find((node) => !node.closest("[inert]") && (node.getAttribute("aria-label") === ${JSON.stringify(label)} || node.textContent === ${JSON.stringify(label)})); found?.setAttribute("data-target", ""); found?.scrollIntoView({ block: "nearest", behavior: "instant" }); return Boolean(found); })()`)
  .then((isThere) => { assert.ok(isThere, `no button "${label}"`); return "[data-target]"; });
const press = async (page, label, within) => page.click(await button(page, label, within));
const focused = (page) => page.evaluate("document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.slice(0, 60)");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const tab = async (page, back = false) => { await page.key("Tab", { keyCode: 9, modifiers: back ? SHIFT : 0 }); return focused(page); };

/* The side panel ---------------------------------------------------------------------------------------------------------------- */

// parity: P08-004, P08-005, P07-177, P08-122
check("a call opened in the work process stacks on it, and Back returns to the same row and scroll", { scene: "work", lang: "en" }, async (page) => {
  await page.click(".pn-work-row.is-more");
  assert.equal(await page.evaluate("document.querySelector('.pn-work-row.is-more')"), null);
  await page.evaluate("document.querySelector('.pn-work-list').scrollTop = 90");
  await page.settle();
  await page.click(".pn-work-row", { index: 5 });
  assert.deepEqual(await calls(page, "openCall"), [["grep"]]);
  assert.equal(await page.evaluate("document.querySelector('[data-page=workProcess]').inert"), true);
  const back = await button(page, "Back to Work Process");
  assert.equal(await page.evaluate("document.querySelector('[data-target]').title"), "Back to Work Process (⌘[)");
  await page.click(back);
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-work-list').scrollTop, document.querySelectorAll('.pn-page').length, document.querySelectorAll('.pn-work-row').length]"), [90, 1, 15]);
  assert.match(await focused(page), /grep/);
  // With one page there is nowhere to go back to: no button, and the shortcut does nothing.
  const backs = () => page.evaluate("[...document.querySelectorAll('.pn-header button')].filter((node) => node.getAttribute('aria-label').startsWith('Back')).length");
  assert.equal(await backs(), 0);
  await page.key("[", { code: "BracketLeft", keyCode: 219, modifiers: CTRL });
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-page]')].map((node) => node.dataset.page)"), ["workProcess"]);
  await page.click(".pn-work-row", { index: 5 });
  assert.equal(await backs(), 1);
  await page.key("[", { code: "BracketLeft", keyCode: 219, modifiers: CTRL });
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-work-list').scrollTop, document.querySelectorAll('.pn-page').length, document.querySelectorAll('.pn-work-row').length]"), [90, 1, 15]);
  await page.key("Escape");
  assert.equal((await calls(page, "close")).length, 1);
}, [480, 400]);

// parity: P08-049
check("the panel takes the keyboard when it opens and gives it back when it closes", { scene: "work", closed: "" }, async (page) => {
  await page.evaluate("document.querySelector('#opener').focus()");
  await page.key("Enter", { text: "\r" });
  await page.until("the panel is open", "document.querySelector('.pn-side')");
  assert.equal(await page.evaluate("document.activeElement.className"), "pn-work");
  await page.key("Escape");
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-side'), document.activeElement.id]"), [null, "opener"]);
});

// parity: P08-046
check("Tab goes through a page in the order it is read", { scene: "call:edit", lang: "en" }, async (page) => {
  const order = [];
  for (let step = 0; step < 8; step += 1) order.push(await tab(page));
  assert.deepEqual(order.slice(0, 5), ["Previous Call", "Next Call", "Copy all", "Open in Tool History", "Close Panel"]);
  assert.equal(order[6], "Open File");
});

/* Work process ------------------------------------------------------------------------------------------------------------------ */

// parity: P08-116, P08-117, P08-119
check("a folded run unfolds in place and the keyboard goes on from there", { scene: "work", lang: "en" }, async (page) => {
  assert.deepEqual(await text(page, ".pn-work-list > .pn-status"), ["This request · 2 thoughts · 15 tool calls"]);
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.pn-work-row').length, document.querySelector('.is-more').textContent, document.querySelector('.is-running').textContent.includes('Running')]"), [4, "12 more tool calls", true]);
  const top = (await page.box(".pn-work-row")).y;
  await page.evaluate("document.querySelector('.is-more').focus()");
  await page.key("Enter", { text: "\r" });
  await page.settle();
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-work-row').length"), 15);
  assert.match(await focused(page), /edit/);
  assert.equal(top, (await page.box(".pn-work-row")).y);
}, [480, 900]);

// parity: P08-118, P08-114
check("the list follows new text until the reader scrolls up more than 24 points", { scene: "work" }, async (page) => {
  const grow = (words) => page.evaluate(`harness.set({ work: { ...harness.data.work, entries: harness.data.work.entries.slice(0, 3), messages: [...harness.data.messages.slice(0, 2), { ...harness.data.messages[2], text: "word ".repeat(${words}) }] } })`).then(() => page.settle());
  const gap = () => page.evaluate("(() => { const node = document.querySelector('.pn-work-list'); return Math.round(node.scrollHeight - node.clientHeight - node.scrollTop); })()");
  await grow(400);
  assert.equal(await gap(), 0);
  assert.match((await text(page, ".pn-thought.is-live h3"))[0], /생각/);
  await page.evaluate("document.querySelector('.pn-work-list').scrollTop -= 20");
  await page.settle();
  await grow(500);
  assert.equal(await gap(), 0);
  await page.evaluate("document.querySelector('.pn-work-list').scrollTop -= 60");
  await page.settle();
  const before = await page.evaluate("document.querySelector('.pn-work-list').scrollTop");
  await grow(700);
  assert.equal(await page.evaluate("document.querySelector('.pn-work-list').scrollTop"), before);
}, [480, 400]);

// parity: P08-120, P08-121
check("copy says so for a moment, and an empty panel has nothing to copy", { scene: "work", lang: "en" }, async (page) => {
  await press(page, "Copy all");
  assert.match((await calls(page, "copyText"))[0][0], /^Thinking · .*\nThe cookie name[^]*- read session\.ts\n- bash/);
  const icon = () => page.evaluate("document.querySelector('.pn-header [aria-label=\"Copy all\"] path').getAttribute('d')");
  const copied = await icon();
  await wait(1_600);
  assert.notEqual(await icon(), copied);
  await page.open({ scene: "work-empty", lang: "en" });
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-empty').textContent, document.querySelector('[aria-label=\"Copy all\"]').disabled]"), ["Nothing to show for this request yetThinking and tool calls appear here as they happen.", true]);
});

for (const scale of [1, 2]) {
  // parity: P08-119
  check(`the work process keeps the Mac's sizes at ${scale}x`, { scene: "work" }, async (page) => {
    await page.size(480, 560, scale);
    await page.settle();
    const at = async (selector, index) => { const { x, y, width, height } = await page.box(selector, index); return [x, y, width, height]; };
    assert.deepEqual(await at(".pn-header"), [0, 0, 480, 40]);
    assert.deepEqual((await at(".pn-tool", 2)).slice(2), [28, 28]);
    const [first, second] = [await at(".pn-work-row", 0), await at(".pn-work-row", 1)];
    assert.deepEqual([first[0], first[2], first[3], second[1] - first[1]], [16, 448, 22, 30]);
    const thought = await at(".pn-thought h3");
    assert.deepEqual([thought[0], thought[3], (await at(".pn-thought p"))[1] - thought[1]], [16, 14, 18]);
  });
}

/* One call ---------------------------------------------------------------------------------------------------------------------- */

// parity: P08-047, P08-048, P08-069
check("Alt and the arrows step through the turn; a call read once is not read again", { scene: "call:read", lang: "en" }, async (page) => {
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-position').textContent, document.querySelector('[aria-label=\"Previous Call\"]').disabled]"), ["1 / 15", true]);
  await page.key("ArrowDown", { modifiers: ALT });
  await page.key("ArrowDown", { modifiers: ALT });
  await page.key("ArrowUp", { modifiers: ALT });
  assert.deepEqual(await calls(page, "select"), [["bash"], ["edit"], ["bash"]]);
  assert.deepEqual((await calls(page, "load")).filter(([id]) => id === "bash"), [["bash", "arguments"], ["bash", "result"]]);
  await press(page, "Next Call");
  assert.equal(await page.evaluate("document.querySelector('.pn-header-title').textContent"), "session.ts");
});

// parity: P08-057, P08-023, P08-066, P08-060
check("a failed command shows its folder, exit code and output, and opens its log until that fails", { scene: "call:bash", lang: "en" }, async (page) => {
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-facts').innerText.split('\\n').filter(Boolean), document.querySelector('.pn-command').innerText]"), [["~/work/shop/web", "Exit code 1", "12s"], "$ pnpm test --filter login"]);
  const lines = await page.evaluate("(() => { const node = document.querySelector('.pn-lines'); return [node.scrollWidth > node.clientWidth, getComputedStyle(node).color === getComputedStyle(document.querySelector('.pn-command')).color, document.querySelector('.pn-call-body').scrollWidth <= document.querySelector('.pn-call-body').clientWidth]; })()");
  assert.deepEqual(lines, [true, true, true]);
  await page.evaluate("harness.answers.openFile = false");
  await press(page, "Open Full Log");
  assert.deepEqual(await calls(page, "openFile"), [["C:\\Users\\kim\\AppData\\Local\\Temp\\pi-bash-1.log"]]);
  assert.match((await text(page, ".pn-call-body > .pn-status")).at(-1), /The first 40 lines were left out · Could not open the file/);
});

// parity: P08-060, P08-028
check("line numbers are neither selected nor read aloud", { scene: "call:read", lang: "en" }, async (page) => {
  await page.evaluate("getSelection().selectAllChildren(document.querySelector('.pn-numbered'))");
  assert.match(await page.copy(), /^import \{ store \}[^]*\}$/);
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-numbers').getAttribute('aria-hidden'), document.querySelector('.pn-numbers').textContent.split('\\n')[0]]"), ["true", "12"]);
  assert.match((await text(page, ".pn-facts"))[0], /Lines 12–17 of 59/);
});

// parity: P08-058
check("a long command folds after 12 lines", { scene: "call:script", lang: "en" }, async (page) => {
  const lines = () => page.evaluate("document.querySelector('.pn-command').textContent.split('\\n').length");
  assert.equal(await lines(), 12);
  await press(page, "Show 8 More Lines");
  assert.equal(await lines(), 20);
  await press(page, "Show Less");
  assert.equal(await lines(), 12);
  assert.match((await text(page, ".pn-facts"))[0], /No output/);
});

// parity: P08-063, P08-032
check("a diff tints whole rows and cuts long lines", { scene: "call:edit" }, async (page) => {
  const rows = await page.evaluate("[...document.querySelectorAll('.pn-diff-line')].map((node) => [node.className.split('is-')[1], node.offsetWidth === node.parentElement.clientWidth, getComputedStyle(node).backgroundColor])");
  assert.deepEqual(rows.map(([kind]) => kind), ["gap", "context", "context", "removed", "added", "added", "context", "gap"]);
  assert.ok(rows.every(([, isWhole]) => isWhole));
  assert.deepEqual([rows[3][2], rows[4][2]], ["rgba(229, 72, 77, 0.13)", "rgba(52, 211, 153, 0.16)"]);
});

// parity: P08-065, P08-029
check("an image a read looked at is shown, or said to be gone", { scene: "call:image", lang: "en" }, async (page) => {
  await page.until("the picture is there", "document.querySelector('.pn-image img')?.naturalWidth > 0");
  assert.deepEqual(await calls(page, "readImage"), [["C:\\Users\\kim\\work\\shop\\shots\\login.png"]]);
  const image = await page.box(".pn-image img");
  assert.ok(image.width <= 568);
  await page.evaluate("(harness.answers.readImage = undefined, harness.open('read'), 0)");
  await page.settle();
  await page.evaluate("(harness.open('image'), 0)");
  await page.until("the panel says so", "document.querySelector('.pn-call-body').textContent.includes('The file is no longer there')");
});

// parity: P08-051, P08-053, P08-074
check("while the original is read the preview shows, and a failed read offers another try", { scene: "call:grep", lang: "en" }, async (page) => {
  await page.evaluate("(harness.answers.load = new Promise(() => {}), harness.open('mcp'), 0)");
  await page.settle();
  assert.match(await page.evaluate("document.querySelector('.pn-call-body').innerText"), /Loading original…[^]*쿠키 이름이 겹치는/);
  await page.evaluate("(harness.answers.load = Promise.reject(new Error('offline')), harness.answers.load.catch(() => {}), harness.open('web'), 0)");
  await page.until("it settled", "document.querySelector('.pn-call-body').textContent.includes('Retry')");
  assert.match(await page.evaluate("document.querySelector('.pn-call-body').innerText"), /Stored preview · may not include the full original · Retry/);
  await page.evaluate("(delete harness.answers.load, 0)");
  await press(page, "Retry");
  await page.until("it is read", "!document.querySelector('.pn-call-body').textContent.includes('Stored preview')");
  assert.deepEqual(await text(page, ".pn-list-title"), ["MDN Web Docs", "web.dev"]);
  // The button that was pressed is gone; the panel still hears the keyboard.
  await page.key("Escape");
  assert.equal((await calls(page, "close")).length, 1);
});

// parity: P08-052, P08-055
check("a call that finishes on screen fills in, and one not saved yet is read again", { scene: "call:running", lang: "en" }, async (page) => {
  assert.match((await text(page, ".pn-facts"))[0], /Running/);
  await wait(700);
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-call-body').textContent.includes('Loading'), document.querySelector('.pn-call-body').textContent.includes('Stored preview')]"), [false, false]);
  await page.evaluate("(harness.answers.load = { status: 'pending' }, harness.set({ tools: harness.data.tools.map((tool) => tool.toolCallId === 'running' ? { ...tool, status: 'succeeded', durationMs: 900 } : tool) }), 0)");
  await wait(700);
  assert.match(await page.evaluate("document.querySelector('.pn-call-body').textContent"), /Loading original/);
  await page.evaluate("(harness.answers.load = { status: 'ready', text: 'built in 0.9s' }, 0)");
  await page.until("the result is there", "document.querySelector('.pn-lines')?.textContent === 'built in 0.9s'");
});

// parity: P08-061
check("past 3,000 lines the panel stops drawing and copy still has everything", { scene: "call:mcp", lang: "en" }, async (page) => {
  await page.evaluate("(harness.answers.load = { status: 'ready', text: Array.from({ length: 3500 }, (_, index) => 'line ' + index).join('\\n') }, harness.open('user-bash-1'), harness.open('grep'), 0)");
  await page.settle();
  await page.evaluate("(harness.open('bash'), 0)");
  await page.until("the output is there", "document.querySelector('.pn-lines')?.textContent.startsWith('line 0')");
  assert.equal(await page.evaluate("document.querySelector('.pn-lines').textContent.split('\\n').length"), 3000);
  assert.match(await page.evaluate("document.querySelector('.pn-call-body').textContent"), /Showing the first 3000 lines\. Copy to get all of it\./);
  await press(page, "Copy all");
  assert.equal(await page.evaluate("harness.calls.at(-1)[1].split('\\n').length"), 3500);
});

// parity: P08-068
check("a call that is not in the turn leaves an empty header and says there is nothing", { scene: "call:gone", lang: "en" }, async (page) => {
  await page.evaluate("0");
  await page.open({ scene: "call:read", lang: "en" });
  await page.evaluate("(harness.open('gone'), 0)");
  await page.settle();
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-header-title').textContent, document.querySelector('.pn-empty').textContent, document.querySelector('[aria-label=\"Copy all\"]').disabled]"), ["", "No tool calls recorded yet", true]);
});

/* Tool history ------------------------------------------------------------------------------------------------------------------ */

const WINDOW = [900, 720];
const row = (page, title) => page.evaluate(`(() => { document.querySelector("[data-row]")?.removeAttribute("data-row"); const found = [...document.querySelectorAll(".pn-entry")].find((node) => node.querySelector(".pn-entry-title").textContent === ${JSON.stringify(title)}); found?.setAttribute("data-row", ""); found?.scrollIntoView({ block: "start", behavior: "instant" }); return Boolean(found); })()`).then((isThere) => assert.ok(isThere, title));

// parity: P08-083, P08-088, P08-093
check("the window switches between the turn and the whole conversation", { scene: "history", lang: "en" }, async (page) => {
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-entry').length"), 13);
  await page.click(".pn-menu-title");
  await press(page, "Whole conversation", ".pn-menu");
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-entry').length"), 15);
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-entry-row').offsetHeight, document.querySelector('.pn-status-icon svg').getAttribute('aria-label')]"), [30, "Done"]);
  const tops = await page.evaluate("[...document.querySelectorAll('.pn-entry-title')].map((node) => node.getBoundingClientRect().x)");
  assert.equal(new Set(tops).size, 1);
  await page.open({ scene: "history", whole: "" });
  assert.equal(await page.evaluate("document.querySelector('.pn-menu-title')"), null);
}, WINDOW);

// parity: P08-084, P08-087
check("Ctrl+F searches, Escape clears, and filters say how many are shown", { scene: "history", lang: "en" }, async (page) => {
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("cookie");
  assert.match((await text(page, ".pn-history-count > span"))[0], /^\d+ \/ 13 shown$/);
  await page.type("zzz");
  assert.deepEqual(await text(page, ".pn-history-empty"), ["No tool calls match these filters"]);
  await page.key("Escape");
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-field'), document.querySelectorAll('.pn-entry').length]"), [null, 13]);
  await press(page, "Filters and view options");
  await press(page, "Failures only", ".pn-menu");
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-entry').length"), 1);
  await press(page, "Clear filters");
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-entry').length"), 13);
}, WINDOW);

// parity: P08-086
check("the options menu works with the keyboard and gives the focus back", { scene: "history", lang: "en" }, async (page) => {
  await press(page, "Filters and view options");
  assert.equal(await focused(page), "read");
  await page.key("ArrowUp");
  assert.equal(await focused(page), "Refresh");
  await page.key("Escape");
  assert.equal(await focused(page), "Filters and view options");
}, WINDOW);

// parity: P08-094, P08-095, P08-096, P08-102
check("a failed command opens under its title, keeps its color, and has the raw response apart", { scene: "history", whole: "", lang: "en" }, async (page) => {
  await row(page, "로그인 테스트 실행");
  await page.click("[data-row] .pn-entry-row");
  await page.until("the output is there", "document.querySelector('[data-row] .pn-block.has-edge')");
  const [title, block] = [await page.box("[data-row] .pn-entry-title"), await page.box("[data-row] .pn-block")];
  assert.ok(Math.abs(title.x - block.x) <= 1.5, `${title.x} ${block.x}`);
  assert.match((await text(page, "[data-row] .pn-entry-actions"))[0], /^Exit code 1Lines: 42/);
  assert.equal(await page.evaluate("document.querySelector('[data-row] .has-edge').textContent.includes('Command exited')"), false);
  await press(page, "Tool response", "[data-row]");
  assert.match((await text(page, "[data-row] .pn-extra .pn-block"))[0], /Command exited with code 1$/);
  await press(page, "Input", "[data-row]");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-row] .pn-extra').length"), 1);
  await press(page, "Close", "[data-row] .pn-extra");
  await page.click("[data-row] .pn-entry-row");
  assert.equal(await page.evaluate("document.querySelector('[data-row] .pn-entry-detail')"), null);
  await page.click("[data-row] .pn-entry-row");
  await page.until("it is read again", "document.querySelector('[data-row] .has-edge')");
  assert.equal((await calls(page, "load")).length, 4);
}, WINDOW);

// parity: P08-098, P08-100, P08-101, P08-097
check("saved input draws edits, tasks and answers", { scene: "history", lang: "en" }, async (page) => {
  const open = async (title) => { await row(page, title); await page.click("[data-row] .pn-entry-row"); await page.until("the detail is there", "document.querySelector('[data-row] .pn-entry-detail > :nth-child(2)') && !document.querySelector('[data-row] .pn-loading')"); return page.evaluate("document.querySelector('[data-row] .pn-entry-detail').innerText"); };
  assert.match(await open("session.ts"), /src\/auth\/session\.ts[^]*−[^]*"sid"[^]*\+[^]*604_800/);
  assert.match(await open("Task list updated"), /1 \/ 3[^]*원인 찾기[^]*쿠키 이름 바꾸기/);
  assert.match(await open("쿠키 이름"), /어떤 이름을 쓸까요\?\s*shop_sid\s*이유가 있나요\?\s*다른 서비스와/);
  assert.match(await open("hosts"), /EACCES/);
  await press(page, "Tool record options", "[data-row]");
  await press(page, "Attempted changes", ".pn-menu");
  assert.match((await text(page, "[data-row] .pn-extra"))[0], /Attempted changes[^]*127\.0\.0\.1 shop\.test/);
}, WINDOW);

// parity: P08-105
check("a file's path opens it, its menu shows or copies it, and a failure says so", { scene: "history", lang: "en" }, async (page) => {
  await row(page, "릴리즈 노트.md");
  await page.click("[data-row] .pn-entry-row");
  await page.until("the path is there", "document.querySelector('[data-row] .pn-file-path')");
  const file = "C:\\Users\\kim\\work\\shop\\docs\\릴리즈 노트.md";
  await page.click("[data-row] .pn-file-path");
  assert.deepEqual(await calls(page, "openFile"), [[file]]);
  const point = await page.centre("[data-row] .pn-file-path");
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "right", clickCount: 1 });
  await page.settle();
  assert.deepEqual(await text(page, ".pn-menu button"), ["Open", "Reveal in Finder", "Copy path"]);
  await press(page, "Copy path", ".pn-menu");
  assert.deepEqual(await calls(page, "copyText"), [[file]]);
  await page.evaluate("harness.answers.openFile = false");
  await page.click("[data-row] .pn-file-path");
  assert.equal(await page.evaluate("document.querySelector('dialog').matches(':modal') && document.querySelector('dialog h2').textContent"), "Could not open the file");
  await page.key("Escape");
  assert.equal(await page.evaluate("document.querySelector('dialog')"), null);
}, WINDOW);

check("on Windows the menu of a path names File Explorer and a step names its Windows key", { scene: "call:read", lang: "en", platform: "windows" }, async (page) => {
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Next Call\"]').title"), "Next Call (Alt+↓)");
  await page.open({ scene: "history", lang: "en", platform: "windows" });
  await row(page, "릴리즈 노트.md");
  await page.click("[data-row] .pn-entry-row");
  await page.until("the path is there", "document.querySelector('[data-row] .pn-file-path')");
  const point = await page.centre("[data-row] .pn-file-path");
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...point, button: "right", clickCount: 1 });
  await page.settle();
  assert.deepEqual(await text(page, ".pn-menu button"), ["Open", "Reveal in File Explorer", "Copy path"]);
}, WINDOW);

// parity: P08-082
check("calls that arrive keep open rows and the reading place, also with 800 of them", { scene: "history", whole: "" }, async (page) => {
  await page.evaluate("harness.many = Array.from({ length: 800 }, (_, index) => ({ toolCallId: 'many' + index, name: 'bash', status: 'succeeded', argsPreview: JSON.stringify({ command: 'echo ' + index }), startedAt: harness.data.at(index) }))");
  await page.evaluate("(harness.set({ tools: harness.many }), 0)");
  await page.settle();
  await page.evaluate("document.querySelector('.pn-history-list').scrollTop = 6000");
  await page.settle();
  const [index, top] = await page.evaluate("(() => { const rows = [...document.querySelectorAll('.pn-entry')]; const index = rows.findIndex((node) => node.getBoundingClientRect().top > 300); return [index, rows[index].getBoundingClientRect().top]; })()");
  await page.click(".pn-entry-row", { index });
  await page.evaluate(`(harness.set({ tools: [...harness.many, { ...harness.many[0], toolCallId: 'new', status: 'running' }] }), 0)`);
  await page.settle();
  assert.deepEqual(await page.evaluate(`(() => { const rows = document.querySelectorAll('.pn-entry'); return [rows.length, rows[${index}].getBoundingClientRect().top, rows[${index}].classList.contains('is-expanded')]; })()`), [801, top, true]);
}, WINDOW);

/* Reports ----------------------------------------------------------------------------------------------------------------------- */

const drawReport = async (page, change) => { await page.evaluate(`(harness.set({ report: { ...harness.data.reports[0], ...${JSON.stringify(change)} } }), 0)`); await page.settle(); };
/** What a color of the design is in this page. */
const colorOf = (page, color) => page.evaluate(`(() => { const node = document.createElement("i"); node.style.backgroundColor = ${JSON.stringify(color)}; document.querySelector(".pn").append(node); const found = getComputedStyle(node).backgroundColor; node.remove(); return found; })()`);
/** The page's frames come when they are called for, at the time they are told: `at(150)` is 150 ms after the first. */
async function stillFrames(page) {
  await page.evaluate(`(() => { const queue = []; globalThis.__frames = queue; const own = globalThis.requestAnimationFrame; globalThis.__move = () => { globalThis.requestAnimationFrame = own; }; globalThis.requestAnimationFrame = (call) => queue.push(call); })()`);
  // Preact runs its effects by a timer where no frame comes; the first frames are for whatever they ask for.
  return { at: async (ms) => { for (let round = 0; round < (ms === 0 ? 8 : 1); round += 1) { await page.evaluate(`(() => { for (const call of globalThis.__frames.splice(0)) call(${1_000 + ms}); })()`); if (ms === 0) await wait(60); } return page.evaluate("document.querySelector('.pn-report-scroll').scrollTop"); }, move: () => page.evaluate("globalThis.__move()") };
}
/** 0.2 s from where it was to `end`, slow at both ends, and nothing after. */
async function glides(page, act, end) {
  const from = await page.evaluate("document.querySelector('.pn-report-scroll').scrollTop");
  const frames = await stillFrames(page);
  await act();
  assert.equal(await frames.at(0), from);
  const [quarter, middle, late, last] = [await frames.at(50), await frames.at(100), await frames.at(190), await frames.at(200)];
  const to = await page.evaluate(end);
  assert.ok(Math.abs(to - from) > 60, `a way to go: ${from} to ${to}`);
  const near = (value, part) => assert.ok(Math.abs(value - (from + (to - from) * part)) <= 1.5, `${value} is ${part} of the way from ${from} to ${to}`);
  near(quarter, 0.125);
  near(middle, 0.5);
  near(late, 0.995);
  near(last, 1);
  assert.equal(await frames.at(400), last);
  await frames.move();
}
/** A key without the harness's wait for frames. */
const quickKey = async (page, key, more) => { for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: 13, ...more }); };

// parity: P07-199
check("search marks the blocks that hold the words, the current one amber and the others in the accent color", { scene: "report", lang: "en" }, async (page) => {
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("shop_sid");
  const marks = "[document.querySelector('.pn-search-count').textContent, [...document.querySelectorAll('[data-match]')].map((node) => [node.tagName, node.dataset.match])]";
  assert.deepEqual(await page.evaluate(marks), ["1 / 2", [["P", "current"], ["PRE", "other"]]]);
  const fills = await page.evaluate("[...document.querySelectorAll('[data-match]')].map((node) => getComputedStyle(node, '::after').backgroundColor)");
  assert.deepEqual(fills, [await colorOf(page, "color-mix(in srgb, var(--ds-color-warning) 16%, transparent)"), await colorOf(page, "var(--ds-color-accent-subtle)")]);
  assert.notEqual(fills[0], fills[1]);
  // Behind the block, 6 beyond its sides and 4 above and below.
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-match]')].map((node) => { const mark = getComputedStyle(node, '::after'); const own = getComputedStyle(node); const reach = (side, border) => -parseFloat(mark[side]) - parseFloat(own[border]); return [reach('top', 'borderTopWidth'), reach('bottom', 'borderBottomWidth'), reach('left', 'borderLeftWidth'), reach('right', 'borderRightWidth'), mark.zIndex, mark.borderRadius]; })"), Array(2).fill([4, 4, 6, 6, "-1", "8px"]));
  // Blocks and not words: nothing inside them is marked.
  assert.equal(await page.evaluate("document.querySelectorAll('.pn-report-text mark, .pn-report-text [data-match] [data-match]').length"), 0);
});

// parity: P07-199
check("a search starts at its first match again with another text, another tab and another Ctrl+F", { scene: "report-window", quiet: "", lang: "en" }, async (page) => {
  const state = () => page.evaluate("[document.querySelector('.pn-search-count').textContent, document.querySelectorAll('[data-match=current]').length]");
  const reports = (first) => page.evaluate(`(harness.set({ tabs: [{ ...harness.data.reports[0], markdown: ${JSON.stringify(first)} }, { ...harness.data.reports[1], markdown: "one word\\n\\nother" }], selected: harness.data.reports[0].id }), 0)`).then(() => page.settle());
  await reports("a word\n\nword two\n\nword three");
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("word");
  await page.key("Enter");
  await page.key("Enter");
  assert.deepEqual(await state(), ["3 / 3", 1]);
  await page.click(".pn-tab", { index: 1 });
  assert.deepEqual(await state(), ["1 / 1", 1]);
  await page.click(".pn-tab", { index: 0 });
  await page.evaluate("document.querySelector('.pn-search input').focus()");
  await page.key("Enter");
  assert.deepEqual(await state(), ["2 / 3", 1]);
  await reports("a word\n\nword two\n\nword three\n\nword four");
  assert.deepEqual(await state(), ["1 / 4", 1]);
  await page.key("Enter");
  await page.key("f", { modifiers: CTRL });
  assert.deepEqual(await state(), ["1 / 4", 1]);
  // The same message, opened from its card once more.
  await page.key("Enter");
  await page.key("Enter");
  assert.deepEqual(await state(), ["3 / 4", 1]);
  await page.evaluate("(harness.again(), 0)");
  await page.settle();
  assert.deepEqual(await state(), ["1 / 4", 1]);
}, [860, 680]);

// parity: P07-199
check("a diagram is found by its source and not by what is drawn around it, and a table by the words of its cells", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { markdown: "```mermaid\nflowchart LR\n  A[Login] --> B[Done]\n```\n\n| cart | 42 |\n| --- | --- |\n| pear | 7 |\n\nEnd" });
  await page.until("the diagram is drawn", "document.querySelector('.md-mermaid svg')");
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  const found = async (words) => {
    await page.evaluate("document.querySelector('.pn-search input').select()");
    await page.type(words);
    return page.evaluate("[...document.querySelectorAll('[data-match]')].map((node) => node.className || node.tagName)");
  };
  assert.deepEqual([await found("flowchart LR"), await found("Show source"), await found("Login"), await found("cart 42"), await found("cart42")], [["rd-diagram"], [], ["rd-diagram"], ["TABLE"], []]);
});

// parity: P07-200
check("Return and Shift+Return step through the matches around both ends, and each comes to the middle in 0.2 s", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { markdown: `needle one\n\n${"Words of a paragraph. ".repeat(80)}\n\nneedle two\n\n${"Words of a paragraph. ".repeat(80)}\n\nneedle three\n\n${"Words of a paragraph. ".repeat(80)}` });
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("needle");
  const count = async () => (await text(page, ".pn-search-count"))[0];
  assert.equal(await count(), "1 / 3");
  const middle = "(() => { const view = document.querySelector('.pn-report-scroll'); const node = document.querySelector('[data-match=current]').getBoundingClientRect(); return view.scrollTop + node.top - view.getBoundingClientRect().top - (view.clientHeight - node.height) / 2; })()";
  await glides(page, () => quickKey(page, "Enter"), middle);
  assert.equal(await count(), "2 / 3");
  await glides(page, () => quickKey(page, "Enter"), middle);
  assert.equal(await count(), "3 / 3");
  await page.key("Enter");
  assert.equal(await count(), "1 / 3");
  await page.key("Enter", { modifiers: SHIFT });
  assert.equal(await count(), "3 / 3");
  await page.key("Enter", { modifiers: SHIFT });
  assert.equal(await count(), "2 / 3");
});

// parity: P07-201
check("closing the search leaves nothing behind", { scene: "report", lang: "en" }, async (page) => {
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("shop_sid");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-match]').length"), 2);
  await press(page, "Close search");
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-search'), document.querySelectorAll('[data-match]').length, harness.calls.some(([name]) => name === 'close')]"), [null, 0, false]);
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-search input').value, document.querySelectorAll('[data-match]').length]"), ["", 0]);
});

// parity: P07-181
check("Ctrl+R and Esc close the panel, Esc after the search and then the outline", { scene: "report", lang: "en" }, async (page) => {
  const open = () => page.evaluate("[document.querySelector('.pn-search') !== null, document.querySelector('.pn-outline') !== null, document.querySelector('.pn-side') !== null]");
  const again = async () => { await page.evaluate("document.querySelector('#opener').click()"); await page.until("it is open", "document.querySelector('.pn-side .pn-report-text h1, .pn-side .pn-report-text h2')"); await page.settle(); };
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  assert.deepEqual(await open(), [true, true, true]);
  await page.key("Escape");
  assert.deepEqual(await open(), [false, true, true]);
  await page.key("Escape");
  assert.deepEqual(await open(), [false, false, true]);
  await page.key("Escape");
  assert.deepEqual(await open(), [false, false, false]);
  await again();
  await page.key("r", { modifiers: CTRL });
  assert.deepEqual([await open(), (await calls(page, "close")).length], [[false, false, false], 2]);
});

// parity: P07-179
check("a report's header has Back, the title, three sections, the tools, Open in Window and Close, 40 high", { scene: "work", lang: "en" }, async (page) => {
  await page.size(900, 640);
  await page.evaluate("harness.back()");
  await page.settle();
  await drawReport(page, { markdown: "# One\n\n## Inner\n\n# Two\n\n# Three\n\n# Four" });
  await page.settle();
  const parts = await page.evaluate("[...document.querySelectorAll('[data-page=report] .pn-header :is(button, h2, .pn-header-subtitle, .pn-tool-divider)')].map((node) => node.getAttribute('aria-label') ?? (node.textContent || '|'))");
  assert.deepEqual(parts, ["Back to Work Process", "10:15 응답", "One · Two · Three", "Toggle report outline", "Search report", "Copy", "More", "|", "Open in Window", "Close Panel"]);
  assert.equal((await page.box("[data-page=report] .pn-header")).height, 40);
  // From the left to the right, in that order.
  assert.equal(await page.evaluate("(() => { const at = [...document.querySelectorAll('[data-page=report] .pn-header :is(button, h2, .pn-header-subtitle)')].map((node) => node.getBoundingClientRect().x); return at.every((x, index) => index === 0 || x > at[index - 1]); })()"), true);
});

// parity: P07-202
check("the outline is off at first, comes with the button or its shortcut, and lists headings 1 to 3 where there are two", { scene: "report", lang: "en" }, async (page) => {
  const shown = () => page.evaluate("document.querySelector('.pn-outline') && [...document.querySelectorAll('.pn-outline button')].map((node) => [node.textContent, node.dataset.level])");
  const offered = () => page.evaluate("document.querySelector('[aria-label=\"Toggle report outline\"]') !== null");
  await drawReport(page, { markdown: "# One\n\n## Two\n\n### Three\n\n#### Four\n\nText" });
  assert.deepEqual([await shown(), await offered()], [null, true]);
  await press(page, "Toggle report outline");
  assert.deepEqual(await calls(page, "preferences"), [[{ zoom: 1, showsOutline: true }]]);
  assert.deepEqual(await shown(), [["One", "1"], ["Two", "2"], ["Three", "3"]]);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  assert.deepEqual([await shown(), await calls(page, "preferences")], [null, [[{ zoom: 1, showsOutline: true }], [{ zoom: 1, showsOutline: false }]]]);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  assert.equal((await shown()).length, 3);
  // The choice is kept, but one heading makes no outline.
  await drawReport(page, { markdown: "# One\n\n#### Four\n\nText" });
  assert.deepEqual([await shown(), await offered()], [null, false]);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  assert.equal((await calls(page, "preferences")).length, 3);
});

// parity: P07-203
check("the outline is a column of 192 from 741 points on, and floats over a blur below that", { scene: "report", lang: "en" }, async (page) => {
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  const look = async (width) => {
    await page.size(width, 640);
    await page.settle();
    await page.settle();
    return page.evaluate("(() => { const [outline, words] = ['.pn-outline', '.pn-report-scroll'].map((name) => document.querySelector(name)); const style = getComputedStyle(outline); return [outline.getBoundingClientRect().width, words.getBoundingClientRect().x, style.position, style.backdropFilter]; })()");
  };
  // Beside the text a line of one point stands between the two.
  assert.deepEqual([await look(741), await look(740)], [[193, 193, "static", "none"], [192, 0, "absolute", "blur(24px)"]]);
  // A click beside it takes it away and does nothing else.
  await page.click({ x: 500, y: 300 });
  assert.equal(await page.evaluate("document.querySelector('.pn-outline')"), null);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  await press(page, "코드", ".pn-outline");
  assert.equal(await page.evaluate("document.querySelector('.pn-outline')"), null);
  await page.size(900, 640);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  await page.click(".pn-report-scroll");
  await press(page, "코드", ".pn-outline");
  assert.notEqual(await page.evaluate("document.querySelector('.pn-outline')"), null);
});

// parity: P07-204
check("an entry of the outline brings its heading to the top in 0.2 s, and the section that is read is highlighted", { scene: "report", lang: "en" }, async (page) => {
  await page.size(900, 640);
  await page.key("O", { modifiers: CTRL + SHIFT, code: "KeyO" });
  await page.until("the diagram is drawn", "document.querySelector('.md-mermaid svg')");
  await page.settle();
  const current = () => page.evaluate("[...document.querySelectorAll('.pn-outline [aria-current]')].map((node) => node.textContent)");
  const target = "(() => { const view = document.querySelector('.pn-report-scroll'); return view.scrollTop + [...document.querySelectorAll('.pn-report-text h2')].find((node) => node.textContent === '코드').getBoundingClientRect().top - view.getBoundingClientRect().top; })()";
  await glides(page, () => page.evaluate("[...document.querySelectorAll('.pn-outline button')].find((node) => node.textContent === '코드').click()"), target);
  await page.settle();
  assert.deepEqual(await current(), ["코드"]);
  for (const name of ["바뀐 점", "남은 일"]) {
    await page.evaluate(`[...document.querySelectorAll('.pn-report-text h2')].find((node) => node.textContent === ${JSON.stringify(name)}).scrollIntoView({ behavior: "instant" })`);
    await page.settle();
    if (name === "바뀐 점") assert.deepEqual(await current(), [name]);
  }
  const mark = await page.evaluate("(() => { const style = getComputedStyle(document.querySelector('.pn-outline [aria-current]')); return style.backgroundColor; })()");
  assert.equal(mark, await colorOf(page, "var(--ds-color-accent-subtle)"));
});

// parity: P07-196
check("the words keep to a column of 720 that grows with the text, in the middle, 18, 24 and 28 in", { scene: "report" }, async (page) => {
  await page.size(1_200, 640);
  const long = "Words of a paragraph. ".repeat(40);
  await drawReport(page, { markdown: `${long}\n\n\`\`\`\n${"code ".repeat(80)}\n\`\`\`\n\n| ${"cell ".repeat(40)} | ${"cell ".repeat(60)} |\n| --- | --- |\n| a | b |\n\nEnd` });
  const measure = () => page.evaluate("(() => { const view = document.querySelector('.pn-report-scroll'); const boxes = [...document.querySelectorAll('.rd > *')].map((node) => node.getBoundingClientRect()); const area = view.getBoundingClientRect(); const pad = getComputedStyle(document.querySelector('.pn-report-text')); return { widths: boxes.map(({ width }) => Math.round(width)), left: Math.round(boxes[0].x - area.x), right: Math.round(area.x + view.clientWidth - boxes[0].right), pad: [pad.paddingTop, pad.paddingRight, pad.paddingBottom, pad.paddingLeft], fits: [...document.querySelectorAll('.pn-report-text pre, .pn-report-text table')].every((node) => node.scrollWidth <= node.clientWidth + 1) && view.scrollWidth <= view.clientWidth }; })()");
  const wide = await measure();
  assert.deepEqual([wide.widths, wide.pad, wide.fits], [[720, 720, 720, 720], ["18px", "24px", "28px", "24px"], true]);
  assert.ok(Math.abs(wide.left - wide.right) <= 1 && wide.left > 200, JSON.stringify(wide));
  await page.key("=", { modifiers: CTRL });
  assert.deepEqual((await measure()).widths, [792, 792, 792, 792]);
  await page.size(600, 640);
  const narrow = await measure();
  assert.deepEqual([narrow.left, narrow.fits], [24, true]);
});

// parity: P07-198
check("zoom scales the words alone, on top of the app's text size, between 0.7 and 2.5", { scene: "report", scale: "1.2" }, async (page) => {
  const size = () => page.evaluate("[Math.round(parseFloat(getComputedStyle(document.querySelector('.pn-report-text p')).fontSize) * 100) / 100, document.querySelector('.pn-header').offsetHeight]");
  assert.deepEqual(await size(), [18, 40]);
  await page.key("=", { modifiers: CTRL });
  await page.key("+", { modifiers: CTRL + SHIFT, code: "Equal", keyCode: 187 });
  assert.deepEqual(await size(), [21.6, 40]);
  await page.key("-", { modifiers: CTRL });
  assert.deepEqual(await size(), [19.8, 40]);
  await page.key("0", { modifiers: CTRL });
  assert.deepEqual(await size(), [18, 40]);
  for (let step = 0; step < 5; step += 1) await page.key("-", { modifiers: CTRL });
  assert.deepEqual(await size(), [12.6, 40]);
  for (let step = 0; step < 20; step += 1) await page.key("=", { modifiers: CTRL });
  assert.deepEqual(await size(), [45, 40]);
});

const SECOND = "(() => { const node = [...document.querySelectorAll('.pn-report-text p')].find((item) => item.textContent.startsWith('2번째')); return Math.round(node.getBoundingClientRect().top); })()";
// parity: P07-207
check("a refreshed report keeps its place, another one starts at the top", { scene: "report" }, async (page) => {
  await page.until("the diagram is drawn", "document.querySelector('.md-mermaid')");
  await page.evaluate("document.querySelector('.pn-report-scroll').scrollTop = 700");
  await page.settle();
  const before = await page.evaluate(SECOND);
  await page.evaluate("(harness.set({ report: { ...harness.data.reports[0], markdown: 'A new first paragraph.\\n\\nAnd a second one.\\n\\n' + harness.data.reports[0].markdown } }), 0)");
  await page.settle();
  await page.settle();
  assert.ok(Math.abs(await page.evaluate(SECOND) - before) <= 1);
  await page.evaluate("(harness.set({ report: { ...harness.data.reports[1], markdown: harness.data.reports[0].markdown } }), 0)");
  await page.settle();
  assert.equal(await page.evaluate("document.querySelector('.pn-report-scroll').scrollTop"), 0);
});

// parity: P07-182
check("the same report opens again where the reader was and as large, another one at its start", { scene: "report" }, async (page) => {
  const scrolled = "document.querySelector('.pn-report-scroll').scrollTop";
  const again = async () => {
    await page.key("Escape");
    await page.until("it closed", "document.querySelector('.pn-side') === null");
    await page.evaluate("document.querySelector('#opener').click()");
    await page.until("it is open and its diagram drawn", "document.querySelector('.pn-side .md-mermaid svg')");
    await page.settle();
    await page.settle();
  };
  await page.until("the diagram is drawn", "document.querySelector('.md-mermaid svg')");
  // At the start all of the room above the first line is in sight.
  await again();
  assert.deepEqual(await page.evaluate(`[${scrolled}, document.querySelector('.rd').getBoundingClientRect().top - document.querySelector('.pn-report-scroll').getBoundingClientRect().top]`), [0, 18]);
  await page.key("=", { modifiers: CTRL });
  await page.evaluate(`${scrolled} = 700`);
  await page.settle();
  const [top, at, size] = [await page.evaluate(scrolled), await page.evaluate(SECOND), await page.evaluate("getComputedStyle(document.querySelector('.pn-report-text p')).fontSize")];
  await again();
  assert.deepEqual([await page.evaluate(scrolled), await page.evaluate(SECOND), await page.evaluate("getComputedStyle(document.querySelector('.pn-report-text p')).fontSize")], [top, at, size]);
  assert.deepEqual([top, size], [700, "16.5px"]);
  await page.key("Escape");
  await page.evaluate("(harness.set({ report: { ...harness.data.reports[1], markdown: harness.data.reports[0].markdown } }), 0)");
  await page.evaluate("document.querySelector('#opener').click()");
  await page.until("the other one", "document.querySelector('.pn-side .pn-report-text h2')");
  await page.settle();
  assert.equal(await page.evaluate(scrolled), 0);
});

// parity: P07-182
check("a panel closed with its search open opens with it and where the reader was, or at the first match when the search was at another", { scene: "report", lang: "en" }, async (page) => {
  const far = "Words of a paragraph. ".repeat(80);
  await drawReport(page, { markdown: `needle one\n\n${far}\n\nneedle two\n\n${far}\n\n${far}\n\nEnd` });
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("needle");
  const scrolled = "document.querySelector('.pn-report-scroll').scrollTop";
  const state = `[document.querySelector('.pn-search input')?.value, document.querySelector('.pn-search-count')?.textContent, ${scrolled}]`;
  await page.until("the first match", `document.querySelector('.pn-search-count').textContent === '1 / 2'`);
  // A glide is over after its 0.2 s: the page's frames say when nothing moves any more.
  const rest = () => page.evaluate(`new Promise((done) => { let [last, still] = [-1, 0]; const look = () => { const now = ${scrolled}; still = now === last ? still + 1 : 0; last = now; if (still > 20) done(now); else requestAnimationFrame(look); }; look(); })`);
  await rest();
  await page.evaluate(`${scrolled} = 700`);
  await page.settle();
  const again = async () => { await press(page, "Close Panel"); await page.until("it closed", "document.querySelector('.pn-side') === null"); await page.evaluate("document.querySelector('#opener').click()"); await page.until("it is open", "document.querySelector('.pn-side .pn-report-text p')"); await page.settle(); await rest(); };
  await again();
  assert.deepEqual(await page.evaluate(state), ["needle", "1 / 2", 700]);
  await page.evaluate("document.querySelector('.pn-search input').focus()");
  await page.key("Enter");
  assert.ok(await rest() > 0);
  assert.equal((await page.evaluate(state))[1], "2 / 2");
  await again();
  assert.deepEqual(await page.evaluate(state), ["needle", "1 / 2", 0]);
  // One that was closed stays closed.
  await page.key("Escape");
  await again();
  assert.deepEqual(await page.evaluate("[document.querySelector('.pn-search'), document.querySelectorAll('[data-match]').length]"), [null, 0]);
});

// parity: P07-200
check("a reader who scrolls in the turn a match is drawn is not taken back to it", { scene: "report", lang: "en" }, async (page) => {
  const far = "Words of a paragraph. ".repeat(80);
  await drawReport(page, { markdown: `needle one\n\n${far}\n\nneedle two\n\n${far}\n\n${far}\n\nEnd` });
  await page.key("f", { modifiers: CTRL });
  await page.settle();
  await page.type("needle");
  await page.until("both matches", "document.querySelector('.pn-search-count').textContent === '1 / 2'");
  const end = await page.evaluate(`new Promise((done) => {
    const [view, count] = [document.querySelector(".pn-report-scroll"), document.querySelector(".pn-search-count")];
    new MutationObserver((_, observer) => {
      if (count.textContent !== "2 / 2") return;
      observer.disconnect();
      view.scrollTop = 900;
      let frames = 0;
      const look = () => ((frames += 1) > 40 ? done(view.scrollTop) : requestAnimationFrame(look));
      look();
    }).observe(count, { childList: true, characterData: true, subtree: true });
    document.querySelector(".pn-search input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  })`);
  assert.equal(end, 900);
});

// parity: P07-205
check("copy takes the Markdown and says so with a check for 1.5 s; an empty report has nothing to copy", { scene: "report", lang: "en" }, async (page) => {
  const look = () => page.evaluate("(() => { const node = [...document.querySelectorAll('.pn-report-tools .pn-tool')].find((item) => ['Copy', 'Copied'].includes(item.getAttribute('aria-label'))); return [node.textContent, node.querySelector('path').getAttribute('d'), node.dataset.active !== undefined, node.disabled]; })()");
  const [, icon] = await look();
  await page.evaluate("(() => { globalThis.__timers = []; const own = setTimeout; globalThis.setTimeout = (call, ms, ...more) => { if (ms === 1500) { __timers.push(call); return -1; } return own(call, ms, ...more); }; })()");
  await press(page, "Copy");
  assert.equal(await page.evaluate("harness.calls.at(-1)[1] === harness.data.reports[0].markdown"), true);
  const [word, check, isActive] = await look();
  assert.deepEqual([word, check !== icon, isActive], ["Copied", true, true]);
  // The one timer of 1.5 s, and nothing before it.
  assert.equal(await page.evaluate("__timers.length"), 1);
  await page.evaluate("(__timers.shift()(), 0)");
  await page.settle();
  assert.deepEqual(await look(), ["", icon, false, false]);
  // Another text was not copied.
  await press(page, "Copy");
  assert.equal((await look())[0], "Copied");
  await drawReport(page, { markdown: "Another text" });
  assert.equal((await look())[0], "");
  await drawReport(page, { markdown: "" });
  assert.equal((await look())[3], true);
});

// parity: P07-208
check("a report without words says that it has none", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { id: "x", markdown: " " });
  assert.deepEqual(await text(page, ".pn-report-empty"), ["This report has no content."]);
});

check("the menu asks for the file, and the window button for the window", { scene: "report", lang: "en" }, async (page) => {
  await press(page, "More");
  await press(page, "Show in Finder", ".pn-menu");
  assert.equal((await calls(page, "revealReport")).length, 1);
  await press(page, "Open in Window");
  assert.deepEqual(await calls(page, "detach"), [["report"]]);
});

// parity: P07-211
check("a fence closes with as many marks or more, and an open one is code to the end", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { markdown: "````\n```\ninner\n```\n````\n\n```js\nunclosed" });
  assert.deepEqual(await text(page, ".pn-report-text pre"), ["```\ninner\n```", "unclosed"]);
});

// parity: P07-215
check("a report's table starts every column at the left, pads a short row and joins what a long one has too much of", { scene: "report" }, async (page) => {
  await drawReport(page, { markdown: "| a | b | c |\n|:-|:-:|-:|\n| 1 | 2 |\n| 1 | 2 | 3 | 4 |" });
  assert.deepEqual(await page.evaluate("[[...document.querySelectorAll('.rd tr')].map((row) => [...row.children].map((cell) => cell.textContent.trim())), [...new Set([...document.querySelectorAll('.rd :is(th, td)')].map((cell) => getComputedStyle(cell).textAlign))]]"), [[["a", "b", "c"], ["1", "2", ""], ["1", "2", "3 | 4"]], ["start"]]);
});

const DIAGRAMS = {
  "Flowchart": ["flowchart LR\n  A[Cart] --> B[Paid]", "Cart"],
  "Sequence diagram": ["sequenceDiagram\n  Shop->>Bank: charge\n  Bank-->>Shop: ok", "charge"],
  "State diagram": ["stateDiagram-v2\n  [*] --> Open\n  Open --> Closed\n  Closed --> [*]", "Closed"],
  "Class diagram": ["classDiagram\n  class Cart {\n    +total() int\n  }\n  Cart <|-- Basket", "Basket"],
  "ER diagram": ["erDiagram\n  CUSTOMER ||--o{ ORDER : places", "CUSTOMER"],
  "Pie chart": ["pie title Pets\n  \"Dogs\" : 386\n  \"Cats\" : 85", "Dogs"],
  "Mind map": ["mindmap\n  root((Picky))\n    Mac\n    Phone", "Phone"],
  "Timeline": ["timeline\n  title Release\n  2026-11 : beta\n  2026-12 : stable", "stable"],
  "Git graph": ["gitGraph\n  commit\n  branch feat\n  checkout feat\n  commit\n  checkout main\n  merge feat", "feat"],
};
// parity: P07-218, P07-227
check("nine kinds of diagram are drawn without a network, each an image named by its kind", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { markdown: Object.values(DIAGRAMS).map(([source]) => `\`\`\`mermaid\n${source}\n\`\`\``).join("\n\n") });
  await page.until("all are drawn", `document.querySelectorAll('.md-mermaid svg').length === ${Object.keys(DIAGRAMS).length}`);
  const drawn = await page.evaluate("[...document.querySelectorAll('.md-mermaid')].map((node) => { const image = node.querySelector('svg'); return [node.querySelector('.md-mermaid-kind').textContent, image.getAttribute('role'), image.getAttribute('aria-label'), [...image.querySelectorAll('text')].map((word) => word.textContent).join(' '), image.querySelectorAll('path').length > 0]; })");
  assert.deepEqual(drawn.map(([caption, role, label]) => [caption, role, label]), Object.keys(DIAGRAMS).map((kind) => [kind, "img", kind]));
  for (const [index, [, word]] of Object.values(DIAGRAMS).entries()) assert.ok(drawn[index][3].includes(word) && drawn[index][4], `${word} in ${JSON.stringify(drawn[index])}`);
  assert.deepEqual(await page.evaluate("performance.getEntriesByType('resource').map(({ name }) => new URL(name)).filter(({ protocol, origin }) => protocol.startsWith('http') && origin !== location.origin).map(String)"), []);
});

// parity: P07-219
check("a source that cannot be drawn is code and no error: unsupported, empty, broken, or over 20,000 characters", { scene: "report", lang: "en" }, async (page) => {
  await page.evaluate("(() => { globalThis.__errors = []; addEventListener('error', ({ message }) => __errors.push(message)); addEventListener('unhandledrejection', ({ reason }) => __errors.push(String(reason))); })()");
  const sized = (length) => { const start = "flowchart LR\n  A[Cart] --> B[Paid]\n%% "; return start + "x".repeat(length - start.length); };
  const sources = ["gantt\n  title Plan\n  section A\n  Task : a1, 2026-01-01, 3d", "", "pie\n  nonsense", "nonsense here", sized(20_001), sized(20_000)];
  await drawReport(page, { markdown: sources.map((source) => `\`\`\`mermaid\n${source}\n\`\`\``).join("\n\n") });
  await page.until("the last one is drawn", "document.querySelector('.rd-diagram:last-child svg')");
  await page.settle();
  const shown = await page.evaluate("[...document.querySelectorAll('.rd-diagram')].map((node) => (node.querySelector('svg') ? 'drawn' : node.querySelector('pre').textContent.trim().slice(0, 60)))");
  assert.deepEqual(shown, [...sources.slice(0, 5).map((source) => source.trim().slice(0, 60)), "drawn"]);
  assert.deepEqual([await page.evaluate("__errors"), await page.evaluate("document.querySelectorAll('.pn-report-text [role=alert]').length")], [[], 0]);
});

// parity: P07-221
check("a diagram has the frame of the report's code, its kind on the left and the switch to its source on the right", { scene: "report", lang: "en" }, async (page) => {
  await drawReport(page, { markdown: "```\ncode\n```\n\n```mermaid\nflowchart LR\n  A[Cart] --> B[Paid] --> C[Sent] --> D[Done]\n```" });
  await page.until("it is drawn", "document.querySelector('.md-mermaid svg')");
  const look = () => page.evaluate(`(() => {
    const [frame, kind, toggle, scroll, drawing, source] = ['.md-mermaid', '.md-mermaid-kind', '.md-mermaid-toggle', '.md-mermaid-scroll', '.md-mermaid-svg', '.md-mermaid-source'].map((name) => document.querySelector(name));
    const [box, left, right] = [frame, kind, toggle].map((node) => node.getBoundingClientRect());
    const round = (value) => Math.round(value * 10) / 10;
    const style = getComputedStyle(frame); const label = drawing?.querySelector('text');
    return { radius: style.borderRadius, fill: style.backgroundColor, left: round(left.x - box.x), right: round(box.right - right.right), kind: kind.textContent, toggle: toggle.textContent, caption: [getComputedStyle(kind).fontSize, getComputedStyle(kind).fontWeight, getComputedStyle(toggle).fontSize], pad: getComputedStyle(scroll).padding,
      size: drawing ? round(parseFloat(getComputedStyle(label).fontSize) * drawing.getBoundingClientRect().width / drawing.viewBox.baseVal.width) : getComputedStyle(source).fontSize, source: source?.textContent };
  })()`);
  const drawn = await look();
  assert.deepEqual(drawn, { radius: "12px", fill: await colorOf(page, "var(--ds-color-surface2)"), left: 12, right: 12, kind: "Flowchart", toggle: "Show source", caption: ["12px", "500", "12px"], pad: "6px 12px 12px", size: 14 });
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.pn-report-text pre')).fontSize"), "14px");
  await press(page, "Show source");
  const source = await look();
  assert.deepEqual([source.kind, source.toggle, source.size, source.source], ["Flowchart", "Show diagram", "14px", "flowchart LR\n  A[Cart] --> B[Paid] --> C[Sent] --> D[Done]"]);
  await press(page, "Show diagram");
  // The words of all of it follow the zoom, its insets do not.
  await page.key("=", { modifiers: CTRL });
  await page.settle();
  const larger = await look();
  assert.deepEqual([larger.toggle, larger.size, larger.caption, larger.left, larger.radius], ["Show source", 15.4, ["13.2px", "500", "13.2px"], 12, "12px"]);
});

// parity: P07-224
check("a wide diagram scrolls sideways under a fade of 36 points that goes at its end, after a zoom and a new width too", { scene: "report", lang: "en" }, async (page) => {
  const chain = (count) => Array.from({ length: count }, (_, index) => `A${index}[단계 ${index}] --> A${index + 1}[단계 ${index + 1}]`).join("\n");
  await drawReport(page, { markdown: `\`\`\`mermaid\nflowchart LR\n${chain(12)}\n\`\`\`` });
  await page.until("the diagram is drawn", "document.querySelector('.md-mermaid svg')");
  await page.settle();
  const fade = () => page.evaluate("getComputedStyle(document.querySelector('.md-mermaid-scroll')).maskImage");
  const scroller = "document.querySelector('.md-mermaid-scroll')";
  assert.deepEqual([await fade(), await page.evaluate(`[getComputedStyle(${scroller}).overflowX, ${scroller}.scrollWidth > ${scroller}.clientWidth]`)], ["linear-gradient(to left, rgba(0, 0, 0, 0) 0px, rgb(0, 0, 0) 36px)", ["auto", true]]);
  await page.evaluate(`${scroller}.scrollLeft = 1e6`);
  await page.settle();
  assert.equal(await fade(), "none");
  // One that fits has none, until the words are larger or the window is narrower.
  await drawReport(page, { markdown: `\`\`\`mermaid\nflowchart LR\n${chain(2)}\n\`\`\`` });
  await page.size(600, 640);
  await page.settle();
  assert.equal(await fade(), "none");
  const width = await page.evaluate(`${scroller}.scrollWidth`);
  await page.size(Math.max(200, width - 20), 640);
  await page.until("a fade in a narrower window", `getComputedStyle(${scroller}).maskImage !== 'none'`);
  await page.size(600, 640);
  await page.until("none in a wide one", `getComputedStyle(${scroller}).maskImage === 'none'`);
  for (let step = 0; step < 15; step += 1) await page.key("=", { modifiers: CTRL });
  await page.until("a fade at a larger size", `getComputedStyle(${scroller}).maskImage !== 'none'`);
});

// parity: P07-226, P07-225
check("a diagram may be wider than the words, follows the zoom, and shows its source by itself", { scene: "report", lang: "en" }, async (page) => {
  const row = (name) => `flowchart LR\n${Array.from({ length: 6 }, (_, index) => `${name}${index}[Step number ${index}] -->|then| ${name}${index + 1}[Step number ${index + 1}]`).join("\n")}`;
  const markdown = `# Head\n\n${"Words of a paragraph. ".repeat(30)}\n\n\`\`\`mermaid\n${row("A")}\n\`\`\`\n\n\`\`\`mermaid\n${row("B")}\n\`\`\`\n\nEnd`;
  await page.evaluate(`(harness.set({ report: { ...harness.data.reports[0], markdown: ${JSON.stringify(markdown)} } }), 0)`);
  await page.until("both are drawn", "document.querySelectorAll('.md-mermaid svg').length === 2");
  const widths = () => page.evaluate("['.rd > p', '.md-mermaid', '.md-mermaid svg'].map((part) => Math.round(document.querySelector(part).getBoundingClientRect().width))");
  const [words, diagram, drawing] = await widths();
  assert.equal(words, 720);
  assert.ok(diagram > 1000 && diagram >= drawing, String([words, diagram, drawing]));
  const [paragraph, frame, scroll] = [await page.box(".rd > p"), await page.box(".md-mermaid"), await page.box(".pn-report-scroll")];
  assert.ok(Math.abs(paragraph.x - frame.x) < 1 && Math.abs(frame.x - scroll.x - (scroll.x + scroll.width - frame.x - frame.width)) < 12, JSON.stringify([paragraph, frame, scroll]));
  await press(page, "Show source", ".rd-diagram");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.md-mermaid')].map((node) => Boolean(node.querySelector('svg')))"), [false, true]);
  await press(page, "Show diagram", ".rd-diagram");
  await page.key("=", { modifiers: CTRL });
  await page.settle();
  assert.ok(Math.abs((await widths())[2] - drawing * 1.1) < 2);
  const colors = await page.evaluate(`(() => { const color = (name) => { const node = document.createElement("i"); node.style.color = "var(--ds-color-text-" + name + ")"; document.body.append(node); const found = getComputedStyle(node).color; node.remove(); return found; }; const of = (part, property) => getComputedStyle(document.querySelector(".md-mermaid svg " + part))[property]; const label = [...document.querySelectorAll(".md-mermaid svg text")].find((node) => node.textContent === "then"); return { label: of("text.mm-text", "fill") === color("primary"), line: of(".mm-stroke.mm-edge", "stroke") === color("secondary"), word: getComputedStyle(label).fill === color("secondary"), border: of(".mm-stroke.mm-border", "stroke") === color("tertiary") }; })()`);
  assert.deepEqual(colors, { label: true, line: true, word: true, border: true });
}, [1500, 700]);

// parity: P07-222, P07-223
check("a diagram's lines meet, and Korean stands in the middle of its boxes", { scene: "report" }, async (page) => {
  const show = async (source) => {
    await page.evaluate(`(harness.set({ report: { ...harness.data.reports[0], markdown: ${JSON.stringify(`\`\`\`mermaid\n${source}\n\`\`\``)} } }), 0)`);
    await page.until("it is drawn", "document.querySelector('.md-mermaid svg') && document.querySelectorAll('.rd > *').length === 1");
    await page.settle();
  };
  await show("flowchart LR\n  A[로그인 화면] --> B(세션 만들기)\n  B -.-> C[끝]\n  A ==> D[저장]");
  // Every stroke's end is on another stroke (or an arrow's), so no box and no line has a gap.
  const loose = await page.evaluate(`(() => {
    const strokes = [...document.querySelectorAll(".md-mermaid svg path.mm-stroke")].flatMap((path) => path.getAttribute("d").split(/(?=M)/)).map((d) => {
      const [x, y] = d.slice(1).split(/[HVQ]/)[0].split(" ").map(Number); const end = [x, y];
      for (const [, command, rest] of d.matchAll(/([HVQ])([^HVQ]+)/g)) { const numbers = rest.trim().split(" ").map(Number); if (command === "H") end[0] = numbers[0]; else if (command === "V") end[1] = numbers[0]; else [end[0], end[1]] = numbers.slice(2); }
      return [[x, y], end];
    });
    const ends = strokes.flatMap((stroke, index) => stroke.map((at) => ({ at, index })));
    const near = ([x, y], [[a, b], [c, d]]) => x >= Math.min(a, c) - 0.15 && x <= Math.max(a, c) + 0.15 && y >= Math.min(b, d) - 0.15 && y <= Math.max(b, d) + 0.15;
    const glyphs = [...document.querySelectorAll(".md-mermaid svg text:not(.mm-label)")].map((node) => [Number(node.getAttribute("x")), Number(node.getAttribute("y")) - 4]);
    return { count: strokes.length, loose: ends.filter(({ at, index }) => !strokes.some((stroke, other) => other !== index && near(at, stroke)) && !glyphs.some(([x, y]) => Math.abs(x - at[0]) <= 8 && Math.abs(y - at[1]) <= 8)).length, curves: document.querySelector(".md-mermaid svg").outerHTML.includes("Q"), dashed: getComputedStyle(document.querySelector(".mm-dashed")).strokeDasharray, heavy: getComputedStyle(document.querySelector(".mm-heavy")).strokeWidth };
  })()`);
  assert.deepEqual([loose.count > 40, loose.loose, loose.curves, loose.dashed, loose.heavy], [true, 0, true, "2.5px, 2px", "2px"], JSON.stringify(loose));
  // A label's middle is the middle between the sides of its box.
  const off = await page.evaluate(`(() => {
    const svg = document.querySelector(".md-mermaid svg").getBoundingClientRect(); const scale = svg.width / document.querySelector(".md-mermaid svg").viewBox.baseVal.width;
    const sides = [...document.querySelectorAll(".md-mermaid svg path.mm-stroke.mm-border")].flatMap((path) => [...path.getAttribute("d").matchAll(/M([\\d.]+) ([\\d.]+)V([\\d.]+)/g)]).map(([, x, from, to]) => ({ x: Number(x) * scale + svg.x, top: Math.min(from, to) * scale + svg.y, bottom: Math.max(from, to) * scale + svg.y }));
    return [...document.querySelectorAll(".md-mermaid svg text.mm-text")].map((node) => { const box = node.getBoundingClientRect(); const [middle, y] = [box.x + box.width / 2, box.y + box.height / 2]; const level = sides.filter(({ top, bottom }) => y >= top - 4 && y <= bottom + 4); const left = Math.max(...level.filter(({ x }) => x < middle).map(({ x }) => x)); const right = Math.min(...level.filter(({ x }) => x > middle).map(({ x }) => x)); return { text: node.textContent, off: Math.round(Math.abs(middle - (left + right) / 2) * 10) / 10, fits: box.x > left && box.right < right }; });
  })()`);
  assert.equal(off.length, 4);
  assert.ok(off.every(({ off, fits }) => off <= 4 && fits), JSON.stringify(off));
  // The bar of an activation is a double line: two rails side by side, each without a gap from its first row to its last.
  await show("sequenceDiagram\n  A->>+B: hi\n  B->>B: think\n  B-->>-A: ok");
  const rails = await page.evaluate(`(() => {
    const upright = [...document.querySelectorAll(".md-mermaid svg path.mm-stroke")].flatMap((path) => [...path.getAttribute("d").matchAll(/M([\\d.]+) ([\\d.]+)V([\\d.]+)/g)]).map(([, x, from, to]) => ({ x: Number(x), top: Math.min(from, to), bottom: Math.max(from, to) }));
    const runs = (x) => { const parts = upright.filter((line) => Math.abs(line.x - x) < 0.05).sort((a, b) => a.top - b.top); const found = []; for (const { top, bottom } of parts) { const last = found.at(-1); if (last && top - last[1] < 0.15) last[1] = Math.max(last[1], bottom); else found.push([top, bottom]); } return found; };
    const pairs = [...new Set(upright.map(({ x }) => x))].filter((x) => upright.some((other) => Math.abs(other.x - x - 3.6) < 0.11));
    return pairs.map((x) => [runs(x), runs([...new Set(upright.map((line) => line.x))].find((other) => Math.abs(other - x - 3.6) < 0.11))]);
  })()`);
  assert.equal(rails.length, 1, JSON.stringify(rails));
  assert.deepEqual(rails[0][0], rails[0][1]);
  assert.ok(rails[0][0].length === 1 && rails[0][0][0][1] - rails[0][0][0][0] >= 30, JSON.stringify(rails));
  await show("pie\n  \"가\" : 30\n  \"나\" : 70");
  const [bars, track] = await page.evaluate("[document.querySelector('.md-mermaid svg .mm-fill:not(.mm-shade)'), document.querySelector('.md-mermaid svg .mm-fill.mm-shade')].map((node) => [node.getAttribute('d').split('M').length - 1, getComputedStyle(node).opacity])");
  // One piece a bar.
  assert.deepEqual([bars, track], [[2, "1"], [2, "0.35"]]);
});

// parity: P26-160
check("what the outline and the search know about a report's blocks holds after a new width and a new zoom", { scene: "report", lang: "en" }, async (page) => {
  await page.size(900, 640);
  await page.key("o", { modifiers: CTRL + SHIFT });
  const goes = async () => {
    await page.evaluate("document.querySelector('.pn-report-scroll').scrollTop = 0");
    await press(page, "코드", ".pn-outline");
    await page.until("the heading is at the top, and the outline says so", "Math.abs([...document.querySelectorAll('.rd h2')][1].getBoundingClientRect().top - document.querySelector('.pn-report-scroll').getBoundingClientRect().top) < 12 && document.querySelector('.pn-outline [aria-current]').textContent === '코드'");
  };
  await goes();
  await page.size(760, 500);
  await page.key("=", { modifiers: CTRL });
  await page.key("=", { modifiers: CTRL });
  await page.settle();
  await goes();
  await page.key("f", { modifiers: CTRL });
  await page.type("SESSION_COOKIE");
  await page.settle();
  // The mark lies on the block itself, wherever that is now.
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-match]')].map((node) => [node.tagName, node.textContent.includes('SESSION_COOKIE'), getComputedStyle(node, '::after').backgroundColor !== 'rgba(0, 0, 0, 0)'])"), [["LI", true, true], ["PRE", true, true]]);
});

// parity: P07-187
check("the report window's first row has the Pickle, its group and the tools, 38 high under a stripe of 3 in the group's color", { scene: "report-window", quiet: "", lang: "en" }, async (page) => {
  const purple = await colorOf(page, "var(--ds-group-purple)");
  assert.deepEqual(await page.evaluate("(() => { const row = document.querySelector('.pn-window-title'); const stripe = getComputedStyle(document.querySelector('.pn-window-header'), '::before'); return [row.getBoundingClientRect().y, row.offsetHeight, [...row.querySelectorAll('h1, .pn-pickle-group, button')].map((node) => node.getAttribute('aria-label') ?? node.textContent), stripe.height, stripe.top, stripe.left, stripe.right, stripe.backgroundColor, getComputedStyle(row.querySelector('.pn-pickle-dot')).backgroundColor]; })()"),
    [0, 38, ["로그인 테스트가 실패하는 원인 찾기", "쇼핑몰", "Open Pickle", "Toggle report outline", "Search report", "Copy", "More"], "3px", "0px", "0px", "0px", purple, purple]);
  // The system's buttons stand at the end of the row, and the tools before them.
  await page.evaluate("document.querySelector('.pn-window-title').style.setProperty('--pn-caption-right', '138px')");
  await page.settle();
  const tool = await page.evaluate("[...document.querySelectorAll('.pn-window-title .pn-tool')].at(-1).getBoundingClientRect().right");
  assert.equal(tool, 860 - 138 - 8);
}, [860, 680]);

// parity: P07-190
check("tabs share the width; the selected one is bold over 2 points of the group's color, and the one under the pointer can be closed", { scene: "report-window", quiet: "", lang: "en" }, async (page) => {
  const tabs = await page.evaluate("[document.querySelector('.pn-tabs').offsetHeight, [...document.querySelectorAll('.pn-tab')].map((node) => { const label = getComputedStyle(node.querySelector('[role=tab]')); const line = getComputedStyle(node, '::after'); return [Math.round(node.getBoundingClientRect().width), label.fontWeight, line.content === 'none' ? null : [line.height, line.bottom, line.backgroundColor]]; })]");
  const line = ["2px", "0px", await colorOf(page, "var(--ds-group-purple)")];
  assert.deepEqual(tabs[0], 28);
  assert.deepEqual(tabs[1].map(([, weight, under]) => [weight, under]), [["600", line], ["400", null], ["400", null]]);
  assert.ok(tabs[1].every(([width]) => Math.abs(width - 860 / 3) < 1), JSON.stringify(tabs));
  const closes = () => page.evaluate("[...document.querySelectorAll('.pn-tab-close')].map((node) => getComputedStyle(node).opacity)");
  await page.mouse("mouseMoved", { x: 400, y: 400 });
  await page.settle();
  assert.deepEqual(await closes(), ["0", "0", "0"]);
  await page.mouse("mouseMoved", await page.centre(".pn-tab", 2));
  await page.settle();
  assert.deepEqual(await closes(), ["0", "0", "1"]);
  const [tab, close] = [await page.box(".pn-tab", 2), await page.box(".pn-tab-close", 2)];
  assert.deepEqual([close.width, close.height, Math.round(close.x - tab.x), close.y - tab.y], [18, 18, 6, 5]);
}, [860, 680]);

// parity: P07-191
check("closing the selected tab selects the one before it, another one none, and the last one closes the window", { scene: "report-window", quiet: "", lang: "en" }, async (page) => {
  await page.evaluate("document.querySelector('.pn-tab [role=tab]').focus()");
  await page.key("ArrowLeft");
  const selected = async () => (await text(page, "[role=tab][aria-selected=true]"))[0]?.slice(0, 5);
  assert.deepEqual([await page.evaluate("document.activeElement.getAttribute('aria-selected')"), await selected()], ["true", "11:03"]);
  const close = async (index) => { await page.mouse("mouseMoved", await page.centre(".pn-tab", index)); await page.click(".pn-tab-close", { index }); };
  await close(0);
  assert.equal(await selected(), "11:03");
  await close(1);
  assert.deepEqual([await selected(), await calls(page, "close")], ["10:42", []]);
  await close(0);
  assert.deepEqual(await calls(page, "close"), [[]]);
}, [860, 680]);

// parity: P07-193
check("the note about the missing room is 308 wide, stays for 6 s from the last time it was needed, and fades over 0.22 s", { scene: "report-window", quiet: "", lang: "en" }, async (page) => {
  await page.evaluate("(() => { globalThis.__timers = new Map(); let next = -1; const [set, clear] = [setTimeout, clearTimeout]; globalThis.setTimeout = (call, ms, ...more) => { if (ms !== 6000 && ms !== 220) return set(call, ms, ...more); __timers.set(next, { call, ms }); return next--; }; globalThis.clearTimeout = (id) => { if (!__timers.delete(id)) clear(id); }; })()");
  const timers = () => page.evaluate("[...__timers].map(([id, { ms }]) => [id, ms])");
  const ring = () => page.evaluate("(() => { const [[id, { call }]] = [...__timers]; __timers.delete(id); call(); })()").then(() => page.settle());
  const note = "document.querySelector('.stage-notice')";
  assert.deepEqual([await page.evaluate(note), await timers()], [null, []]);
  const ask = () => page.evaluate("(harness.noRoom(), 0)").then(() => page.until("its time runs", "__timers.size === 1"));
  await ask();
  assert.deepEqual(await page.evaluate(`[${note}.querySelector('.pn-toast').offsetWidth, ${note}.innerText.split("\\n").filter(Boolean)]`), [308, ["No room beside the card, so it opened in a window", "Make the card narrower to open reports beside it."]]);
  assert.equal(await page.evaluate(`(() => { const style = getComputedStyle(${note}.querySelector('.pn-toast')); return [style.animationName, style.animationDuration].join(); })()`), "pn-appear,0.22s");
  const [[first, ms]] = await timers();
  assert.equal(ms, 6_000);
  await page.evaluate("(harness.noRoom(), 0)");
  await page.until("the time begins again", `__timers.size === 1 && !__timers.has(${first})`);
  assert.equal((await timers())[0][1], 6_000);
  await ring();
  const leaves = () => page.evaluate(`(() => { const style = getComputedStyle(${note}.querySelector('.pn-toast')); return [${note}.dataset.leaving !== undefined, style.transitionProperty, style.transitionDuration]; })()`);
  assert.deepEqual([await leaves(), (await timers()).map(([, time]) => time)], [[true, "opacity", "0.22s"], [220]]);
  await page.until("it is out of sight", `getComputedStyle(${note}.querySelector('.pn-toast')).opacity === '0'`);
  await ring();
  assert.equal(await page.evaluate(note), null);
  // Its button takes it away as well.
  await ask();
  await press(page, "Dismiss");
  assert.equal((await leaves())[0], true);
}, [860, 680]);

// parity: P08-064, P08-062
check("tasks and matches read by their marks and colors", { scene: "call:todo", lang: "en" }, async (page) => {
  const color = (selector) => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).color`);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pn-checklist li')].map((node) => [node.querySelector('svg').getAttribute('aria-label'), node.textContent])"), [["In progress", "쿠키 이름 바꾸기"], ["Pending", "릴리즈 노트 쓰기"], ["Completed", "원인 찾기"]]);
  assert.deepEqual([await color(".pn-checklist .is-completed svg"), await color(".pn-checklist .is-completed")], ["rgb(4, 120, 87)", "rgb(139, 146, 143)"]);
  const rows = Array.from({ length: 700 }, (_, index) => `a.ts:${index + 1}: hit`).join("\n");
  await page.evaluate(`(harness.answers.load = { status: 'ready', text: ${JSON.stringify(rows)} }, harness.open('grep'), 0)`);
  await page.until("the matches are there", "document.querySelectorAll('.pn-lines > span').length === 500");
  assert.deepEqual([await color(".pn-lines .pn-prompt"), await color(".pn-lines")], ["rgb(139, 146, 143)", "rgb(82, 89, 86)"]);
});

// parity: P07-209
check("tool buttons fill under the pointer, tint while on, and fade while off", { scene: "report", lang: "en" }, async (page) => {
  const look = (label) => page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('[aria-label="${label}"]')); return [style.backgroundColor, style.color, style.opacity]; })()`);
  assert.equal((await look("Search report"))[0], "rgba(0, 0, 0, 0)");
  await page.mouse("mouseMoved", await page.centre('[aria-label="Search report"]'));
  await wait(250);
  assert.equal((await look("Search report"))[0], "rgb(240, 241, 241)");
  await press(page, "Search report");
  await wait(250);
  assert.deepEqual((await look("Search report")).slice(0, 2), ["rgba(59, 130, 246, 0.18)", "rgb(29, 78, 216)"]);
  assert.equal((await look("Previous match"))[2], "0.45");
  assert.equal(await page.evaluate("[...document.querySelectorAll('.pn-tool')].every((node) => node.title && node.getAttribute('aria-label'))"), true);
  assert.deepEqual(await page.evaluate("(() => { const node = document.querySelector('[aria-label=\"Search report\"]'); const style = getComputedStyle(node); return [node.offsetWidth, node.offsetHeight, style.transitionProperty, style.transitionDuration]; })()"), [28, 28, "background", "0.15s"]);
});

// parity: P08-103, P08-104
check("a history text block is as high as its text up to 16 lines, and a failed read falls back to the stored preview", { scene: "history", whole: "", lang: "en" }, async (page) => {
  const block = "document.querySelector('[data-row] .pn-entry-detail > .pn-block:last-of-type')";
  await row(page, "로그인 테스트 실행");
  await page.click("[data-row] .pn-entry-row");
  await page.until("the output is there", `${block}?.classList.contains('has-edge')`);
  assert.deepEqual(await page.evaluate(`[${block}.offsetHeight, ${block}.scrollWidth > ${block}.clientWidth, getComputedStyle(${block}).fontSize]`), [256, true, "12px"]);
  await page.evaluate("(harness.answers.load = { status: 'unavailable' }, 0)");
  await row(page, "C012");
  await page.click("[data-row] .pn-entry-row");
  await page.until("the preview is there", `${block} && document.querySelector('[data-row]').textContent.includes('Stored preview')`);
  assert.equal(await page.evaluate(`${block}.offsetHeight`), 46);
  assert.deepEqual(await page.evaluate("[document.querySelector('[data-row] .pn-text-action').textContent, document.querySelector('[data-row] .pn-entry-detail').textContent.includes('Retry')]"), ["Copy stored preview", true]);
}, WINDOW);

/* Notices ----------------------------------------------------------------------------------------------------------------------- */

// parity: P08-210, P08-189, P08-190
check("Undo works for six seconds, whatever the pointer does", { scene: "toast", lang: "en" }, async (page) => {
  await page.evaluate("(harness.slot.show({ ...harness.data.toasts.archived, id: 'a' }), 0)");
  await page.settle();
  await page.mouse("mouseMoved", await page.centre(".pn-toast"));
  await wait(4_500);
  await press(page, "Undo");
  assert.deepEqual([await calls(page, "undo"), await page.evaluate("document.querySelector('.pn-toast')")], [[["a"]], null]);
  await page.evaluate("(harness.slot.show({ ...harness.data.toasts.archived, id: 'b' }), 0)");
  await page.settle();
  await page.mouse("mouseMoved", await page.centre(".pn-toast"));
  await wait(6_200);
  assert.equal(await page.evaluate("document.querySelector('.pn-toast')"), null);
  await page.evaluate("(harness.slot.show(harness.data.toasts.error), 0)");
  await page.settle();
  await press(page, "Dismiss");
  assert.equal(await page.evaluate("document.querySelector('.pn-toast')"), null);
});

// parity: P08-183, P08-182, P08-180
check("cards are 272 points wide with equal buttons, the accent one last", { scene: "service:failed", lang: "en" }, async (page) => {
  const card = await page.evaluate("(() => { const node = document.querySelector('.pn-notice'); const buttons = [...node.querySelectorAll('.pn-notice-buttons button')]; return [node.offsetWidth, getComputedStyle(node).borderRadius, buttons.map((item) => [item.textContent, item.dataset.prominent !== undefined, Math.round(item.getBoundingClientRect().width)]), node.querySelector('.pn-notice-icon').offsetWidth]; })()");
  assert.deepEqual([card[0], card[1], card[3]], [272, "15px", 22]);
  assert.deepEqual(card[2].map(([title, isProminent]) => [title, isProminent]), [["Details", false], ["Try again", true]]);
  assert.equal(card[2][0][2], card[2][1][2]);
  await press(page, "Try again");
  assert.deepEqual(await calls(page, "action"), [["retry"]]);
});

// parity: P08-205, P08-206, P08-208, P24-169
check("a credential's card dims while its answer is on the way and says when it was not taken", { scene: "vault", failed: "", lang: "en" }, async (page) => {
  const cards = await page.evaluate("[...document.querySelectorAll('.pn-notice')].map((node) => [node.getAttribute('aria-label'), [...node.querySelectorAll('button')].map((item) => item.disabled), node.querySelector('[role=alert]')?.textContent])");
  assert.deepEqual(cards, [["Credential waiting to be used, Used in 8 seconds.", [false, false], "Couldn't cancel. It will still be used when the time is up."], ["Credential waiting to be used, Used in 4 seconds.", [true, true], null]]);
  const [first, second] = [await page.box(".pn-notice", 0), await page.box(".pn-notice", 1)];
  assert.equal(second.y - first.y - first.height, 8);
  await press(page, "Use now");
  assert.deepEqual(await calls(page, "useNow"), [["v1"]]);
});

// parity: P08-200
check("an alarm's buttons only ask", { scene: "alarm:ringing", lang: "en" }, async (page) => {
  await press(page, "Snooze 5 min");
  await press(page, "OK");
  assert.deepEqual([await calls(page, "snooze"), await calls(page, "dismiss"), await text(page, ".pn-notice-badge")], [[["a"]], [["a"]], ["+2"]]);
});

/* Lists ------------------------------------------------------------------------------------------------------------------------- */

check("files show where they are, and one that is gone opens nothing", { scene: "files", lang: "en" }, async (page) => {
  const rows = await page.evaluate("[...document.querySelectorAll('.pn-artifact')].map((node) => [node.dataset.state, node.querySelector('.pn-artifact-where .pn-middle-whole').textContent, node.querySelector('.pn-artifact-open').disabled])");
  assert.deepEqual(rows, [["available", "~\\work\\shop\\docs\\릴리즈 노트.md", false], ["available", "~\\work\\shop\\shots\\login.png", false], ["missing", "~\\Downloads\\gone.pdf — Missing (moved or deleted)", true]]);
  assert.match(await page.evaluate("document.querySelectorAll('.pn-middle-shown')[2].textContent"), /^login.+….+\.png$/);
  await page.click(".pn-artifact-open", { index: 1 });
  assert.deepEqual(await calls(page, "revealFile"), [["C:\\Users\\kim\\work\\shop\\shots\\login.png"]]);
});

// parity: P03-194
check("deleting an archived Pickle takes two presses within four seconds", { scene: "archived", lang: "en" }, async (page) => {
  assert.ok((await page.box(".pn-archived ul")).height <= 280);
  const second = () => page.click(".pn-archived li:first-child .pn-archived-buttons button", { index: 1 });
  await second();
  assert.deepEqual(await text(page, "[data-armed]"), ["Click again to delete"]);
  await wait(4_200);
  assert.deepEqual([await text(page, "[data-armed]"), await calls(page, "delete")], [[], []]);
  await second();
  await second();
  assert.deepEqual(await calls(page, "delete"), [["p1"]]);
  await page.settle();
  assert.equal(await focused(page), "Restore Pickle");
  await page.evaluate("harness.answers.restore = 'The folder is gone'");
  await page.click(".pn-archived li:first-child .pn-archived-buttons button");
  assert.deepEqual(await text(page, ".pn-archived-failure"), ["The folder is gone"]);
}, [430, 400]);

// parity: P03-197
check("deleting all asks first, with cancel under Escape", { scene: "archived", lang: "en" }, async (page) => {
  await press(page, "Delete all archived Pickles");
  assert.equal((await text(page, "dialog h2"))[0], "Delete all 9 archived Pickles?");
  await page.key("Escape");
  assert.deepEqual([await page.evaluate("document.querySelector('dialog')"), (await calls(page, "deleteAll")).length], [null, 0]);
  await press(page, "Delete all archived Pickles");
  await press(page, "Delete all", "dialog");
  await page.settle();
  assert.deepEqual(await text(page, ".pn-archived-empty"), ["No archived Pickles."]);
}, [430, 500]);

// parity: P08-214, P08-216
check("archiving with work left asks, and a failure says what to do", { scene: "archiving", lang: "en" }, async (page) => {
  await page.click("#opener");
  assert.deepEqual(await text(page, "dialog h2, dialog button"), ["Archive 로그인 고치기?", "Cancel", "Stop and archive", "Archive without stopping"]);
  await press(page, "Stop and archive", "dialog");
  await page.settle();
  assert.deepEqual(await text(page, "dialog h2, dialog p"), ["Could not archive Pickle", "Picky could not confirm that the work stopped. You can archive it without stopping."]);
  await press(page, "Copy Error Details", "dialog");
  assert.deepEqual(await calls(page, "copyText"), [["Unknown async provider owner"]]);
  await page.key("Escape");
  assert.deepEqual([await page.evaluate("document.querySelector('dialog')"), await calls(page, "archived")], [null, []]);
});

/* Meetings ---------------------------------------------------------------------------------------------------------------------- */

const CARD = [500, 700];
// parity: P08-151
check("a memo is sent with Enter, not with the Enter of an input method, and the field says so for two seconds", { scene: "meeting:live", lang: "en" }, async (page) => {
  assert.equal((await page.box(".pn-meeting-composer > div")).height, 34);
  await page.evaluate("document.querySelector('.pn-meeting-composer input').focus()");
  await page.send("Input.imeSetComposition", { text: "메", selectionStart: 1, selectionEnd: 1 });
  await page.key("Enter", { keyCode: 229 });
  assert.deepEqual(await calls(page, "submit"), []);
  await page.type("메모");
  await page.key("Enter", { text: "\r" });
  const hint = () => page.evaluate("[document.querySelector('.pn-meeting-composer input').value, document.querySelector('.pn-meeting-composer input').placeholder]");
  assert.deepEqual([await calls(page, "submit"), await hint()], [[["메모"]], ["", "Memo saved"]]);
  await wait(2_200);
  assert.deepEqual(await hint(), ["", "Write a memo during the meeting"]);
}, CARD);

// parity: P08-141, P08-130, P08-140
check("a live card shows the newest five lines at one edge, and the x overhangs the corner", { scene: "meeting:live", lang: "en" }, async (page) => {
  const lines = await page.evaluate("[...document.querySelectorAll('.pn-talk-text')].map((node) => node.getBoundingClientRect().x)");
  assert.deepEqual([lines.length, new Set(lines).size], [5, 1]);
  assert.deepEqual(await text(page, ".pn-meeting-caption"), ["Live transcript"]);
  assert.deepEqual(await text(page, ".pn-speaker > .is-shown"), ["Them", "Me", "Them", "Me", "Them"]);
  const colors = (selector) => page.evaluate(`[...new Set([...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => getComputedStyle(node).color))]`);
  const [mine, theirs, settled, revised] = [await colors('.pn-speaker[data-speaker="me"]'), await colors('.pn-speaker[data-speaker="them"]'), await colors(".pn-talk[data-final] p"), await colors(".pn-talk:not([data-final]) p")];
  assert.deepEqual([mine, theirs, settled, revised].map(({ length }) => length), [1, 1, 1, 1]);
  assert.ok(mine[0] !== theirs[0] && settled[0] !== revised[0]);
  assert.deepEqual(await text(page, ".pn-candidate"), ["Action candidate · 마야 님에게 가격표 메일", "Action candidate · 지난달 금액 알려 주기"]);
  const [card, close] = [await page.box(".pn-meeting"), await page.box(".pn-meeting-close")];
  assert.deepEqual([card.width, close.width, close.x + close.width - card.x - card.width, card.y - close.y], [446, 18, 6, 6]);
  await page.click(".pn-meeting-close");
  assert.equal((await calls(page, "close")).length, 1);
}, CARD);

// parity: P08-138, P08-137
check("before the record window a switch stands where Record will be", { scene: "meeting:offered", lang: "en" }, async (page) => {
  const buttons = () => page.evaluate("[...document.querySelectorAll('.pn-card-button')].map((node) => [node.textContent, node.dataset.role])");
  assert.deepEqual(await buttons(), [["Prepare Briefing", "primary"], ["Don't Record", "secondary"]]);
  await page.click(".pn-switch");
  assert.deepEqual(await calls(page, "setAutoRecord"), [[false]]);
  await page.open({ scene: "meeting:upcoming", lang: "en" });
  assert.deepEqual([await buttons(), await page.evaluate("document.querySelector('.pn-switch')")], [[["Don't Record", "secondary"], ["Record", "primary"]], null]);
}, CARD);

// parity: P08-149, P08-166, P08-167, P08-168, P08-170
check("a finished meeting scrolls inside 480 points and its rows keep their width under the pointer", { scene: "meeting:done", lang: "en" }, async (page) => {
  assert.ok((await page.box(".pn-meeting-scroll")).height <= 480);
  const state = () => page.evaluate("(() => { const row = document.querySelector('.pn-action'); return [getComputedStyle(row.querySelector('.pn-action-remove')).opacity, row.querySelector('.pn-action-text').offsetWidth]; })()");
  const [hidden, width] = await state();
  await page.mouse("mouseMoved", await page.centre(".pn-action-title"));
  await page.settle();
  assert.deepEqual([hidden, await state()], ["0", ["1", width]]);
  await page.click(".pn-action-remove");
  await page.click(".pn-action-lead button");
  await page.evaluate("[...document.querySelectorAll('.pn-action-chip')].forEach((node) => node.click())");
  assert.deepEqual([await calls(page, "removeAction"), await calls(page, "setActionDone"), await calls(page, "openPickle"), await calls(page, "handOff")], [[[1]], [[1, true]], [[3], [4]], [[5]]]);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.pn-action-remove')].map((node) => node.disabled)"), [false, false, true, false, false, true, false, false]);
}, [500, 760]);

// parity: P08-157, P08-155
check("a persona's long name is cut at 96 points, and a failure takes the status line", { scene: "meeting:conversationFailed", lang: "en" }, async (page) => {
  assert.equal((await page.box(".pn-speaker")).width, 96);
  assert.deepEqual(await text(page, ".pn-meeting-status.is-warning"), ["Couldn't play the voice. Try saying it again."]);
}, CARD);

for (const theme of ["light", "dark"]) {
  check(`a control gets lighter under the pointer by the same amount whatever its color (${theme})`, { scene: "handoff", lang: "en", theme }, async (page) => {
    const cancel = ".pn-meeting-controls .pn-card-button";
    const { x, y } = await page.box(cancel);
    // What is drawn at the left end of the button, where no letter is.
    const pixel = async () => {
      const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x: x + 5, y: y + 8, width: 1, height: 1, scale: 1 } });
      return page.evaluate(`(async () => { const image = new Image(); image.src = 'data:image/png;base64,${data}'; await image.decode(); const context = document.createElement('canvas').getContext('2d'); context.drawImage(image, 0, 0); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); })()`);
    };
    const resting = await pixel();
    await page.mouse("mouseMoved", await page.centre(cancel));
    await page.until("it is hovered", `document.querySelector("${cancel}[data-hover]")`);
    await page.evaluate("Promise.all(document.getAnimations().map((animation) => animation.finished)).then(() => true)");
    await page.settle();
    // `.brightness(0.06)` adds to each channel.
    const lifted = await pixel();
    lifted.forEach((channel, index) => assert.ok(Math.abs(channel - Math.min(255, resting[index] + 0.06 * 255)) <= 1.5, `${resting} ${lifted}`));
  });
}

// parity: P08-173, P08-174, P08-178, P08-172
check("the sheet hands over what is checked, and nothing when nothing is", { scene: "handoff", lang: "en" }, async (page) => {
  assert.equal((await page.box(".pn-handoff")).width, 360);
  const boxes = () => page.evaluate("[...document.querySelectorAll('[role=checkbox]')].map((node) => [node.getAttribute('aria-label'), node.getAttribute('aria-checked')])");
  assert.deepEqual((await boxes())[1], ["Select 계약서 초안 검토", "false"]);
  await press(page, "Select 계약서 초안 검토");
  await press(page, "Hand 4 to One Pickle");
  assert.deepEqual(await page.evaluate("harness.calls.at(-1).slice(0, 2)"), ["confirm", [1, 2, 5, 7]]);
  for (let index = 0; index < 4; index += 1) await page.click("[role=checkbox]", { index });
  assert.equal(await page.evaluate("[...document.querySelectorAll('.pn-card-button')].at(-1).textContent + [...document.querySelectorAll('.pn-card-button')].at(-1).disabled"), "Choose What to Hand Offtrue");
  await page.key("Escape");
  assert.equal((await calls(page, "cancel")).length, 1);
});

// parity: P08-144, P08-145, P08-158, P08-162
check("a recording and a conversation have the same two buttons, and the next meeting asks", { scene: "meeting:live", lang: "en" }, async (page) => {
  const roles = () => page.evaluate("[...document.querySelectorAll('.pn-meeting-body > .pn-meeting-controls .pn-card-button')].map((node) => [node.textContent, node.dataset.role])");
  assert.deepEqual(await roles(), [["Pause", "secondary"], ["End Recording", "destructive"]]);
  await press(page, "Record Next Meeting");
  await press(page, "Pause");
  assert.deepEqual([await calls(page, "switchRecording"), (await calls(page, "togglePause")).length], [[["n"]], 1]);
  await page.open({ scene: "meeting:conversationPaused", lang: "en" });
  assert.deepEqual([await roles(), await page.evaluate("document.querySelector('.pn-meeting-composer')")], [[["End Conversation", "secondary"], ["Continue Conversation", "primary"]], null]);
}, CARD);

// parity: P08-160, P08-161, P08-152
check("a finished conversation shows its feedback and can go on", { scene: "meeting:conversationDone", lang: "en" }, async (page) => {
  assert.match(await page.evaluate("document.querySelector('.pn-meeting').innerText"), /악마의 대변인 · 18 min[^]*Feedback[^]*Continue the conversation and the notes are written again/);
  assert.equal((await page.box(".pn-card-button")).height, 26);
  await press(page, "Continue Conversation");
  assert.equal((await calls(page, "continueConversation")).length, 1);
}, CARD);

// parity: P08-169, P08-177
check("a narrow pane stacks the status, and the sheet says what goes along", { scene: "actions-hub", lang: "en" }, async (page) => {
  assert.equal(await page.evaluate("[...document.querySelectorAll('.pn-action-chip')].every((node) => node.closest('.pn-action-text') && node.getBoundingClientRect().height === 22)"), true);
  await page.open({ scene: "handoff", lang: "en" });
  assert.match((await text(page, ".pn-handoff-notes"))[0], /Pickles also get the meeting summary.*Gmail drafts, not to send them\.$/);
});

// parity: P08-181
check("without transparency a notice is solid", { scene: "toast:archived" }, async (page) => {
  const look = () => page.evaluate("(() => { const style = getComputedStyle(document.querySelector('.pn-notice')); return [style.backgroundColor, style.backdropFilter]; })()");
  assert.equal((await look())[1], "blur(24px)");
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  assert.deepEqual(await look(), ["rgb(255, 255, 255)", "none"]);
  await page.send("Emulation.setEmulatedMedia", { features: [] });
});

/* Everything -------------------------------------------------------------------------------------------------------------------- */

// Every scene, both languages, a large font: nothing throws, no key shows, and nothing is wider than its panel.
for (const [theme, lang, scale] of [["light", "ko", 1], ["dark", "en", 1.5]]) {
  check(`every scene draws in ${theme}, ${lang}, at ${scale}`, {}, async (page) => {
    const names = await page.evaluate("harness.names");
    assert.ok(names.length > 45);
    for (const scene of names) {
      await page.open({ scene, theme, lang, scale });
      if (scene === "toast" || scene === "archiving") continue;
      const [problem, keys] = await page.evaluate(`(() => {
        const panels = [...document.querySelectorAll('.pn')];
        const wide = panels.flatMap((panel) => { const { right } = panel.getBoundingClientRect(); return [...panel.querySelectorAll('*')].filter((node) => !node.closest('.pn-lines, .pn-block, .pn-changes, .pn-diff, .pn-meeting-close, .pn-middle, .pn-head, .md, svg, [inert]') && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().right > right + 1); });
        return [panels.length === 0 ? 'nothing drawn' : wide[0]?.outerHTML.slice(0, 160), document.body.innerText.match(/\\b(?:hud|meeting|alarm|vault|common|daemonHealth)\\.[a-z][A-Za-z.]+/g)];
      })()`);
      assert.deepEqual([problem, keys], [null, null], scene);
    }
  });
}

const wanted = process.argv.slice(2);
const site = await serveHarness();
const page = await openHarness(site.origin);
let failed = 0;
try {
  for (const { name, query, run, size } of checks) {
    if (wanted.length > 0 && !wanted.some((part) => name.includes(part))) continue;
    try {
      await page.size(...size);
      await page.open(query);
      await run(page);
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 16).join("\n     ")}\n     ${error.stack?.split("\n").find((line) => line.includes("check.mjs")) ?? ""}`);
    }
  }
} finally {
  await page.close();
  await site.close();
}
if (failed > 0) process.exitCode = 1;
console.log(failed === 0 ? "HUD panels: all checks passed" : `HUD panels: ${failed} failed`);
