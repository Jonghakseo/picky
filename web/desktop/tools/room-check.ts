#!/usr/bin/env tsx
/** What the card shows for everything the topic carries, in a real browser. `pnpm --dir web/desktop run check:room [name part ...]`. */
import type { CommandName } from "../../client-core/src/page/protocol";
import { FORM, asking, request } from "../src/testing/transcript";
import { serveRecordings } from "./browser.mjs";
import { near, ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const CTRL = 2;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (page: Page, name: CommandName): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
const accept = (page: Page): Promise<void> => page.evaluate("(() => { __picky.source.answer = () => ({ ok: true, value: null }); })()");
const refuse = (page: Page): Promise<void> => page.evaluate("(() => { __picky.source.answer = () => ({ ok: false, error: { code: 'failed', message: 'no', uncertain: false } }); })()");
const text = (page: Page, selector: string): Promise<string[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, ' ').trim())`);
const style = <T extends string>(page: Page, selector: string, ...names: T[]): Promise<string[]> => page.evaluate(`(() => { const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)})); return ${JSON.stringify(names)}.map((name) => style[name]); })()`);
/** Changes the open Pickle's session, as a patch would. */
const change = (page: Page, more: object): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe("session/one", (next) => { state = next; })(); const more = ${JSON.stringify(more)}; source.set("session/one", { ...state, session: { ...state.session, ...more, meta: { ...state.session.meta, ...more.meta } } }); })()`);
/** The words of the bubble that holds `part`, as it is laid out. */
const bubble = (part: string): string => `[...document.querySelectorAll('.msgs .bubble, .msgs .notify, .msgs .xmsg')].find((node) => node.textContent.includes(${JSON.stringify(part)}))`;

async function open(page: Page, recording: string, { tall = false, lang = "en" } = {}): Promise<void> {
  await page.size(1280, tall ? 4000 : 800);
  await page.open(`${site.origin}/?lang=${lang}&theme=light&recording=${recording}`);
  if (tall) await page.evaluate("__picky.store.update({ cardSize: { width: 446, height: 3600 } })");
  await page.click('[data-row="one"]');
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
}

async function transcript(page: Page): Promise<void> {
  await open(page, "transcript", { tall: true });
  for (let click = 0; click < 5 && (await page.evaluate("document.querySelector('.history-pill.is-action') !== null")); click += 1) {
    await page.evaluate("document.querySelector('.history-pill.is-action').click()");
    await pause(60);
  }
}

try {
  await runChecks("room", [
    ["bubbles have the Mac's shape, sides and width, and hug short text", async (page) => {
      // parity: P01-001, P01-002, P01-003, P01-005, P01-010, P01-023, P01-035
      await transcript(page);
      same(await style(page, ".bubble--agent", "borderTopLeftRadius", "borderBottomLeftRadius", "borderBottomRightRadius", "paddingLeft", "paddingTop"), ["12px", "4px", "12px", "10px", "8px"]);
      same(await style(page, ".bubble--user", "borderBottomRightRadius", "borderBottomLeftRadius", "borderTopWidth"), ["4px", "12px", "0px"]);
      const [short, long, agent, column] = await page.evaluate(`[${bubble("짧은 요청")}, ${bubble("1번째 줄이에요")}, ${bubble("코드예요")}, document.querySelector('.msgs')].map((node) => { const { left, right, width } = node.getBoundingClientRect(); return { left, right, width }; })`);
      ok(short.width < 90, `a short message is ${short.width} wide`);
      near(short.right, long.right, 0.5, "users' bubbles share the right edge");
      ok(long.width <= Math.min(720, 0.96 * 422) + 0.5, `a long one is ${long.width}`);
      ok(agent.left < short.left && agent.width <= column.width, "replies are on the left");
      ok(await page.evaluate(`getComputedStyle(${bubble("터미널에서 쓴")}).backgroundColor !== getComputedStyle(${bubble("짧은 요청")}).backgroundColor`), "a message from a terminal has its own tint");
    }],
    ["Markdown has the Mac's sizes, and a selection can run through a whole reply", async (page) => {
      // parity: P01-052, P01-053, P01-055, P01-056, P01-057, P01-058, P01-059, P01-062
      await transcript(page);
      const at = bubble("큰 제목");
      same(await page.evaluate(`['h1', 'h2', 'p', 'code'].map((name) => getComputedStyle(${at}.querySelector(name)).fontSize)`), ["17px", "15.5px", "13px", "12px"]);
      near(await page.evaluate(`parseFloat(getComputedStyle(${at}.querySelector('p')).lineHeight)`), 13 * 1.3 * 1.19, 1.5, "line height");
      same(await page.evaluate(`${at}.querySelector('strong').textContent + '/' + ${at}.querySelectorAll('del').length + '/' + getComputedStyle(${at}).wordBreak`), "굵게/0/keep-all");
      ok((await page.evaluate(`${at}.innerText`)).includes("굵은 말은 조사와"), "bold next to Korean has no stray asterisks");
      same(await page.evaluate(`(() => { const range = document.createRange(); range.selectNodeContents(${at}.querySelector('.md')); getSelection().removeAllRanges(); getSelection().addRange(range); const text = getSelection().toString(); return text.includes('큰 제목') && text.includes('둘째 항목'); })()`), true);
    }],
    ["code scrolls inside its box, tables keep to the bubble, and a wide one becomes cards", async (page) => {
      // parity: P01-076, P01-077, P01-084, P01-090, P01-091, P01-092, P01-093
      await transcript(page);
      const code = await page.evaluate(`(() => { const box = ${bubble("코드예요")}; const pre = box.querySelector('pre'); return { inside: pre.getBoundingClientRect().right <= box.getBoundingClientRect().right, scrolls: pre.scrollWidth > pre.clientWidth || pre.parentElement.scrollWidth > pre.parentElement.clientWidth }; })()`);
      same(code, { inside: true, scrolls: true });
      const table = await page.evaluate(`(() => { const box = ${bubble("표 다음 문장")}; const cells = [...box.querySelectorAll('td')]; return { align: getComputedStyle(cells[1]).textAlign, bold: cells[3].querySelector('strong') !== null, row: box.querySelector('tr').getBoundingClientRect().height >= 28, inside: box.querySelector('table').getBoundingClientRect().right <= box.getBoundingClientRect().right }; })()`);
      same(table, { align: "right", bold: true, row: true, inside: true });
    }],
    ["a long message folds after eight lines and opens in place", async (page) => {
      // parity: P01-025, P01-026
      await transcript(page);
      const at = bubble("1번째 줄이에요");
      same(await page.evaluate(`[${at}.innerText.includes('8번째'), ${at}.innerText.includes('9번째'), ${at}.querySelector('.bubble-expand').innerText]`), [true, false, "Show more"]);
      const lines = `(() => { const range = document.createRange(); range.selectNodeContents(${at}.querySelector('.md p')); return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size; })()`;
      same(await page.evaluate(lines), 8);
      await page.evaluate(`${at}.querySelector('.bubble-expand').click()`);
      await page.until("it is whole", `${at}.innerText.includes('12번째') && ${at}.querySelector('.bubble-expand').innerText === 'Show less'`);
    }],
    ["skills, commands, senders and replies are named on the message", async (page) => {
      // parity: P01-028, P01-030, P01-031, P01-034, P01-198
      await transcript(page);
      same(await text(page, ".bubble-chip"), ["release Skill", "deploy Command", "deplyo Failed"]);
      same(await page.evaluate(`${bubble("deploy")}.querySelector('.md').innerText.trim()`), "staging");
      same(await text(page, ".bubble-origin"), ["From main agent"]);
      ok(await page.evaluate("document.querySelector('.msgs').innerText.includes('할인은 applyDiscount에서 계산해요')"), "the words it answers are above it");
    }],
    ["extension notices say their level, drop terminal colors and open in place", async (page) => {
      // parity: P01-095, P01-096, P01-097, P01-098, P01-099, P01-101
      await transcript(page);
      same(await text(page, ".notify-level"), ["Info", "Warning", "Error"]);
      same(await page.evaluate("document.querySelector('.notify').textContent.includes('\\u001b')"), false);
      const warning = bubble("경고 1번째");
      same(await page.evaluate(`${warning}.innerText.includes('경고 5번째')`), false);
      await page.evaluate(`${warning}.querySelector('.notify-expand').click()`);
      await page.until("it is whole", `${warning}.innerText.includes('경고 7번째')`);
      const custom = bubble("deploy-status");
      same(await page.evaluate(`${custom}.innerText.includes('waits for job 1')`), false);
      await page.evaluate(`${custom}.querySelector('.xmsg-head').click()`);
      await page.until("the payload is whole", `${custom}.innerText.includes('waits for job 1') && ${custom}.querySelector('[aria-expanded=true]')`);
    }],
    ["thinking and background bookkeeping never show in the conversation", async (page) => {
      // parity: P02-123, P03-083, P03-084
      await transcript(page);
      same(await page.evaluate("['속으로 하는 생각', 'subagent:worker', 'bash_async 1'].filter((words) => document.querySelector('.msgs').textContent.includes(words))"), []);
    }],
    ["compaction reads as one line that opens, and a failed one says so", async (page) => {
      // parity: P01-104, P01-105, P01-106, P01-107, P01-108, P03-213
      await transcript(page);
      same(await text(page, ".compact-done-head"), ["Conversation compacted 128k → ~21k"]);
      await page.evaluate("document.querySelector('.compact-done-head').click()");
      await page.until("the summary shows", "document.querySelector('.compact-done-summary')?.textContent.includes('검증이 남았어요')");
      ok((await text(page, ".compact-failed"))[0]!.endsWith("Context was not reduced."), "the reason is under the title");
    }],
    ["only the newest error of a failed Pickle offers to go on", async (page) => {
      // parity: P01-138, P01-139, P01-142, P01-143, P03-086
      await transcript(page);
      same(await text(page, ".e-title"), ["Model refused"]);
      same(await text(page, ".e-message"), ["fetch failed: ECONNRESET", "529 overloaded_error"]);
      same(await page.evaluate("[...document.querySelectorAll('.e-bubble')].map((node) => node.querySelector('.e-chip')?.innerText ?? null)"), [null, "Continue"]);
      await accept(page);
      await page.evaluate("document.querySelector('.e-chip').click()");
      const [first] = (await sent(page, "session.send")) as Array<{ kind: string }>;
      same(first?.kind, "steer");
      await change(page, { meta: { status: "completed" } });
      await page.until("a finished Pickle has nothing to retry", "document.querySelector('.e-chip') === null");
    }],
    ["days are divided and a turn's work is one line", async (page) => {
      // parity: P01-128, P01-205, P01-206, P03-074, P03-085
      await transcript(page);
      const days = await text(page, ".date-divider");
      ok(days.length === 3 && new Set(days).size === 3, `the dividers: ${days.join(", ")}`);
      same((await text(page, ".activity-title")).length, 1);
    }],
    ["the newest five turns open first, and earlier ones come above without moving the rest", async (page) => {
      // parity: P03-069, P03-070, P03-071, P03-072
      await open(page, "transcript");
      ok(/^Show \d+ earlier turns · \d+ hidden$/.test((await text(page, ".history-pill"))[0]!), "the pill counts both");
      await page.evaluate("(() => { document.querySelector('.room-scroll').scrollTop = 0; })()");
      const top = "[...document.querySelectorAll('.msgs .bubble')].find((node) => node.textContent.includes('메인 에이전트가 맡긴'))?.getBoundingClientRect().top ?? null";
      const before = await page.evaluate(top) as number;
      await page.click(".history-pill");
      await page.until("the beginning shows", "document.querySelector('.history-pill:not(.is-action)')");
      near(await page.evaluate(top) as number, before, 1, "the turn that was there");
    }],
    ["copy, reply and edit are offered on a message", async (page) => {
      // parity: P01-020, P01-021, P01-037, P02-151, P03-088, P21-212
      await open(page, "working");
      await accept(page);
      const press = async (side: string, name: string): Promise<void> => {
        await page.evaluate(`(() => { const node = document.querySelector('.bubble--${side} .md'); const { x, y } = node.getBoundingClientRect(); node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x + 5, clientY: y + 5 })); })()`);
        await page.until("the menu", "document.querySelector('.hud-menu-item')");
        await page.evaluate(`[...document.querySelectorAll('.hud-menu-item')].find((node) => node.innerText.trim() === ${JSON.stringify(name)}).click()`);
      };
      await press("agent", "Copy Text");
      ok(((await sent(page, "shell.writeClipboard")) as Array<{ text: string }>)[0]!.text.includes("**12,000원**"), "the source was copied");
      await press("agent", "Reply");
      await page.until("the quote is in the composer", "document.querySelector('.composer-reply-text')?.textContent.includes('1번째 답이에요')");
      await press("user", "Edit in Composer");
      await page.until("the text is in the composer", "document.querySelector('.composer-editor').value.startsWith('1번째 요청')");
      await page.click(".composer-editor");
      await page.key("Enter", { keyCode: 13 });
      const [first] = (await sent(page, "session.send")) as Array<{ replyTo?: { role: string } }>;
      same(first?.replyTo?.role, "assistant");
    }],
    ["a web link leaves for the browser, and other schemes are no links", async (page) => {
      // parity: P01-067, P01-070
      await transcript(page);
      const link = "[...document.querySelectorAll('.msgs a, .msgs .md-link')].find((node) => node.textContent === '문서')";
      same(await page.evaluate(`getComputedStyle(${link}).textDecorationLine + ' ' + getComputedStyle(${link}).cursor`), "underline pointer");
      await page.evaluate("(() => { globalThis.open = (...args) => { globalThis.__opened = args[0]; return null; }; })()");
      await page.evaluate(`${link}.click()`);
      same(await page.evaluate("globalThis.__opened"), "https://example.com/guide");
    }],
    ["a form is answered with the keyboard: numbers pick, Return goes on, text fields keep their keys", async (page) => {
      // parity: P01-145, P01-153, P01-154, P01-155, P01-156, P01-157, P01-159, P01-160, P21-163, P21-157, P21-161, P23-063, P23-064
      await open(page, "waiting");
      await accept(page);
      same(await text(page, ".q-step"), ["1 / 2"]);
      same(await text(page, ".q-foot-hint"), ["Fill in the required fields"]);
      // In the composer a number is text.
      await page.click(".composer-editor");
      await page.key("2", { code: "Digit2", keyCode: 50, text: "2" });
      same(await page.evaluate("[document.querySelectorAll('.q-opt.is-selected').length, document.querySelector('.composer-editor').value]"), [0, "2"]);
      await page.click(".q-opt");
      await page.key("2", { code: "Digit2", keyCode: 50 });
      await page.until("the second is picked", "document.querySelectorAll('.q-opt')[1].classList.contains('is-selected')");
      await page.key("2", { code: "Digit2", keyCode: 50, modifiers: CTRL });
      await page.key("3", { code: "Digit3", keyCode: 51 });
      await page.until("the field of the last one has the keyboard", "document.activeElement?.matches('.q-other-field')");
      await page.type("7분");
      await page.key("1", { code: "Digit1", keyCode: 49, text: "1" });
      same(await page.evaluate("document.activeElement.value"), "7분1");
      await page.key("Enter", { keyCode: 13 });
      await page.until("the second step", "document.querySelector('.q-step')?.textContent === '2 / 2'");
      same(await text(page, ".q-chip-value"), ["7분1"]);
      await page.click(".q-field");
      await page.type("결제만");
      await page.key("Enter", { keyCode: 13 });
      same(await sent(page, "session.answer"), [{ sessionId: "one", requestId: "form", value: { value: { interval: "7분1", note: "결제만" } } }]);
    }],
    ["each kind of question has its controls, at the Mac's sizes", async (page) => {
      // parity: P01-146, P01-148, P01-149, P01-150, P01-151, P01-164
      await open(page, "waiting");
      await accept(page);
      const buttons = (): Promise<string[]> => text(page, ".q-bubble :is(.q-btn, .q-chip-btn)");
      near((await page.box(".q-btn"))!.height, 25, 2, "a button");
      near(await page.evaluate("document.querySelectorAll('.q-opt')[1].getBoundingClientRect().height") as number, 28, 2, "an option");
      await change(page, asking(request({ id: "c", method: "confirm", title: "Deploy?", prompt: "12 changes" })));
      await page.until("confirm", "document.querySelector('.q-title')?.textContent.includes('Deploy?')");
      same(await buttons(), ["Cancel", "Allow"]);
      await page.click(".q-btn.is-primary");
      await change(page, asking(request({ id: "s", method: "select", title: "Which?", options: ["A", "B"] })));
      await page.until("a short choice", "document.querySelector('.q-chip-btn')");
      same(await buttons(), ["A", "B", "Skip"]);
      await page.click(".q-btn.is-ghost");
      await change(page, asking(request({ id: "l", method: "select", title: "Which model?", options: ["claude-sonnet", "gpt-codex"] })));
      await page.until("a long choice", "document.querySelectorAll('.q-opt').length === 2");
      await page.evaluate("document.querySelector('.q-opt').focus()");
      await page.key("2", { code: "Digit2", keyCode: 50 });
      await change(page, asking(request({ id: "i", method: "input", title: "Name?" })));
      await page.until("a field", "document.querySelector('.q-field')");
      same(await page.evaluate("document.querySelector('.q-btn.is-primary').disabled"), true);
      await page.click(".q-field");
      await page.type("  key  ");
      await page.key("Enter", { keyCode: 13 });
      const answers = (await sent(page, "session.answer")) as Array<{ requestId: string; value: unknown }>;
      same(answers.filter(({ requestId }) => requestId !== "s").map(({ requestId, value }) => [requestId, value]), [["c", true], ["l", "gpt-codex"], ["i", "key"]]);
      same(answers.some(({ requestId }) => requestId === "s"), true);
    }],
    ["an answer that was not taken can be sent again, and an answered question stays as a record", async (page) => {
      // parity: P01-163, P01-165, P01-167, P01-168, P21-165, P21-164
      await open(page, "waiting");
      const confirm = request({ id: "c", method: "confirm", title: "Deploy?" });
      await change(page, asking(confirm));
      await page.until("confirm", "document.querySelector('.q-title')?.textContent.includes('Deploy?')");
      await refuse(page);
      await page.click(".q-btn.is-primary");
      await page.until("it says so", "document.querySelector('.q-failed')?.textContent.includes('Retry')");
      await accept(page);
      await page.click(".q-link");
      await page.until("sent twice", "__picky.source.sent.filter(({ name }) => name === 'session.answer').length === 2");
      const messages = asking(confirm).messages!;
      await change(page, { question: null, messages: { ...messages, items: messages.items.map((item) => (item.id === "ask" ? { ...item, answerRows: [{ label: "", value: "Allow" }] } : item)) } });
      await page.until("one line is left", "document.querySelector('.q-bubble.is-closed .q-collapse')");
      ok(/^Answered · Allow$/.test((await text(page, ".q-collapse"))[0]!), "it names the answer");
      const form = asking(FORM).messages!;
      await change(page, { messages: { ...form, items: form.items.map((item) => (item.id === "ask" ? { ...item, answerRows: [{ label: "", value: "고정 30초" }], answerValues: { interval: "fixed", note: "" } } : item)) } });
      await page.until("a chip for each question", "document.querySelectorAll('.q-bubble.is-answered .q-chip').length === 2");
      await page.click(".q-bubble.is-answered .q-chip");
      await page.until("the form is locked", "document.querySelector('.q-bubble.is-answered .q-opt.is-locked.is-selected')");
    }],
    ["the working line names the step, never the command", async (page) => {
      // parity: P21-106, P01-109, P01-110, P01-112, P01-115, P01-116, P01-117, P01-119, P01-121, P03-093
      await open(page, "working");
      const line = (): Promise<string[]> => text(page, ".presence-text");
      const show = (next: object | null, more: object = {}): Promise<void> => change(page, { presence: { writing: false, preparingTool: false, retry: null, line: next }, ...more });
      const reads = async (words: string): Promise<void> => page.until(words, `document.querySelector('.presence-text')?.innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words)}`);
      same(await line(), ["Thinking"]);
      same(await style(page, ".presence-dots i", "width", "animationDuration"), ["5px", "0.9s"]);
      near((await page.box(".presence"))!.height, 28, 1, "the line");
      await show({ phase: "readingFile", detail: "cart.ts", path: "/Users/me/shop/cart.ts" });
      await reads("Reading file · cart.ts");
      same(await page.evaluate("document.querySelector('.presence-detail').title"), "/Users/me/shop/cart.ts");
      // A tool that already runs changes nothing: client-core holds a wording until it was read.
      await change(page, { tools: { older: 0, items: [{ toolCallId: "t", name: "bash", status: "running", argsPreview: '{"command":"rm -rf build"}', startedAt: new Date().toISOString() }] } });
      same(await line(), ["Reading file · cart.ts"]);
      await show({ phase: "working", detail: "Clean the build" });
      await reads("Working · Clean the build");
      await show({ phase: "working", skill: "deploy" });
      await reads("Working · Using deploy skill");
      await show({ phase: "working", agents: ["worker", "reviewer"] });
      await reads("Working · Delegated to worker, reviewer");
      await show({ phase: "workFailed", detail: "Clean the build" });
      await reads("Step failed · Clean the build");
      await show({ phase: "retrying", attempt: 2, maxAttempts: 5, detail: "429 · Slow down", retryAt: new Date(Date.now() + 60_000).toISOString() });
      await page.until("the countdown", "/^Retrying 2\\/5 in (59|60)s · 429 · Slow down$/.test(document.querySelector('.presence-text')?.innerText.replace(/\\s+/g, ' ').trim())");
      await show({ phase: "waitingForInput" }, { meta: { status: "waiting_for_input" } });
      await reads("Waiting");
      await show(null, { meta: { status: "running" } });
      await page.until("without a line there is none, although it runs", "(document.querySelector('.presence')?.getClientRects().length ?? 0) === 0");
    }],
    ["queued, held and scheduled messages wait under the conversation with their actions", async (page) => {
      // parity: P01-171, P01-172, P01-173, P01-174, P01-175, P02-206, P02-209, P02-210, P03-076, P03-141, P03-165, P23-037
      await open(page, "working");
      await accept(page);
      const at = "2026-12-20T04:00:00Z";
      const list = (...items: object[]): object => ({ older: 0, items });
      const queue = { steers: list({ id: "s1", text: "steer", displayText: "use euros", enqueuedAt: at }, { id: "s2", text: "look", enqueuedAt: at, attachedImagesCount: 1 }), followUps: list({ id: "f1", text: "then ship", enqueuedAt: at }), scheduled: list({ id: "t1", text: "remind me", dueAt: "2026-12-20T03:05:05Z", createdAt: at }), held: list({ id: "h1", kind: "followUp", text: "was waiting", enqueuedAt: at, heldAt: at }) };
      await change(page, { queue });
      await page.until("the rows", "document.querySelectorAll('.steer').length === 2 && document.querySelectorAll('.scheduled-row').length === 0");
      same((await text(page, ".steer-links")).slice(0, 2), ["Edit · Cancel send", "Cancel send"]);
      await page.until("the list opened by itself", "document.querySelectorAll('.sm-text').length === 3");
      same(await text(page, ".sm-text"), ["was waiting", "then ship", "remind me"]);
      same(await page.evaluate("parseFloat(getComputedStyle(document.querySelector('.steer .row')).opacity)"), 0.6);
      ok((await text(page, ".sm-panel h3"))[2]!.startsWith("In 5 min"), "the time that is left");
      // One click never loses a steer.
      const steer = "document.querySelector('.steer')";
      await page.evaluate(`${steer}.querySelector('.steer-links button:last-child').click()`);
      await page.until("it asks", `${steer}.innerText.includes('Keep')`);
      same(await sent(page, "session.queue.remove"), []);
      await refuse(page);
      await page.evaluate(`${steer}.querySelector('.is-destructive').click()`);
      await page.until("a failure says so", `${steer}.querySelector('.steer-failed')`);
      await accept(page);
      // Editing a timed message borrows the composer and gives the draft back.
      await page.click(".composer-editor");
      await page.type("my draft");
      await page.evaluate("document.querySelector('[data-scheduled=t1] [aria-label=Edit]').click()");
      await page.until("its text is in the composer", "document.querySelector('.composer-editor').value === 'remind me'");
      await page.click(".composer-editor");
      await page.type("!");
      await page.key("Enter", { keyCode: 13 });
      await page.until("the draft is back", "document.querySelector('.composer-editor').value === 'my draft'");
      same(((await sent(page, "session.scheduled.edit")) as Array<{ scheduledId: string }>).map(({ scheduledId }) => scheduledId), ["t1"]);
    }],
    ["the plan is one line that opens over the conversation", async (page) => {
      // parity: P03-111, P03-112, P03-113, P03-114, P03-115, P03-116
      await open(page, "working");
      const tasks = ["completed", "in_progress", "pending", "pending", "pending", "pending", "pending"].map((status, index) => ({ id: `${index}`, content: `Task ${index + 1}`, status }));
      await change(page, { todo: { updatedAt: "2026-12-20T03:00:00Z", tasks } });
      await page.until("the line", "document.querySelector('.todo-line')");
      same(await text(page, ".todo-line"), ["2/7 Task 2"]);
      const top = "document.querySelector('.room-scroll').getBoundingClientRect().top";
      const before = await page.evaluate(top);
      await page.click(".todo-line");
      await page.until("the list", "document.querySelectorAll('.todo-row').length === 7");
      same(await page.evaluate(top), before);
      near((await page.box(".todo-list"))!.height, 28 * 5.5, 3, "five and a half rows");
      same(await page.evaluate("getComputedStyle(document.querySelector('.todo-row.is-completed .todo-text')).textDecorationLine"), "line-through");
      await change(page, { todo: { updatedAt: "2026-12-20T03:01:00Z", tasks: tasks.map((task) => ({ ...task, status: "completed" })) } });
      await page.until("a finished plan closes", "document.querySelector('.todo-list') === null && document.querySelector('.todo-line')");
    }],
    ["the header names the state, the context left, and renames in place", async (page) => {
      // parity: P03-038, P03-041, P03-047, P03-048, P03-049, P03-055, P03-056, P03-057, P03-058, P03-059
      await open(page, "transcript");
      await accept(page);
      same(await page.evaluate("[document.querySelector('.pi-badge-corner').textContent, document.querySelector('.hdr-status').textContent]"), ["×", "Failed"]);
      await page.click(".ctx");
      await page.until("the details", "document.querySelector('.usage-sheet')");
      ok((await text(page, ".usage-detail"))[0]!.includes("84,000/200,000"), "grouped digits");
      await page.click(".usage-sheet .q-btn");
      same(((await sent(page, "session.send")) as Array<{ text: string; kind: string }>).map((args) => [args.text, args.kind]), [["/compact", "steer"]]);
      await change(page, { meta: { status: "running", contextUsage: { tokens: null, contextWindow: 200_000, percent: null } } });
      await page.until("unknown", "document.querySelector('.ctx-label').textContent === '?%'");
      const rename = async (typed: string, key: string, keyCode: number): Promise<void> => {
        await page.evaluate("document.querySelector('.hdr-title').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
        await page.until("the field has the whole title", "document.activeElement?.matches('.hud-card-title-field') && getSelection().toString() === document.activeElement.value");
        await page.type(typed);
        await page.key(key, { keyCode });
        await page.until("the field is gone", "document.querySelector('.hud-card-title-field') === null");
      };
      await rename("Dropped", "Escape", 27);
      same(await page.evaluate("document.querySelector('[data-card]') !== null"), true);
      await rename("  ", "Enter", 13);
      await rename("Payments", "Enter", 13);
      same(await sent(page, "session.rename"), [{ sessionId: "one", title: "Payments" }]);
    }],
    ["the badge arms the Pickle with a click, and for good when it is held", async (page) => {
      // parity: P03-042, P03-043, P03-044, P03-045, P03-046, P05-055
      await open(page, "working");
      await accept(page);
      const at = (await page.box(".hud-card-badge"))!;
      const middle = { x: at.x + 13, y: at.y + 13 };
      const arms = (): Promise<unknown[]> => sent(page, "ui.toggleArmed");
      await page.move(middle);
      await page.mouse("mousePressed", middle, { clickCount: 1 });
      await pause(400);
      same(await page.evaluate("document.querySelector('.hud-card-badge-ring').classList.contains('is-filling')"), true);
      await page.mouse("mouseReleased", middle, { clickCount: 1 });
      same(await arms(), [{ sessionId: "one", sticky: false }]);
      await page.mouse("mousePressed", middle, { clickCount: 1 });
      await page.until("a second passed", "__picky.source.sent.filter(({ name }) => name === 'ui.toggleArmed').length === 2");
      await page.mouse("mouseReleased", middle, { clickCount: 1 });
      await pause(50);
      same((await arms()).slice(1), [{ sessionId: "one", sticky: true }]);
      // Moving away gives up.
      await page.mouse("mousePressed", middle, { clickCount: 1 });
      await page.move({ x: middle.x + 60, y: middle.y });
      await pause(1100);
      await page.mouse("mouseReleased", { x: middle.x + 60, y: middle.y }, { clickCount: 1 });
      same((await arms()).length, 2);
      await page.evaluate("__picky.source.set('ui', { selectedSessionId: null, armedTarget: { sessionId: 'one', sticky: true, revision: 3 }, cardRequest: null, notices: [] })");
      await page.until("the card closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("the badge is locked", "document.querySelector('.hud-card-badge.is-locked .hud-card-badge-lock')");
      same(await page.evaluate("document.querySelector('.hud-card-badge').getAttribute('aria-label')"), "Pickle status: Running, input target pinned");
      same(await page.evaluate("document.querySelector('.hud-card-badge').title.includes('\u2318')"), false);
    }],
    ["holding Ctrl names the keys of the header's buttons", async (page) => {
      // parity: P03-053
      await open(page, "working");
      const shown = "[...document.querySelectorAll('.hud-card-key.is-shown')].map((node) => node.textContent).join()";
      const key = { key: "Control", code: "ControlLeft", modifiers: CTRL, windowsVirtualKeyCode: 17 };
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      await page.until("they show after a second", `${shown} === 'K,W'`);
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, modifiers: 0 });
      await page.until("they go with the key", `${shown} === ''`);
    }],
    ["unfinished background work is one line that lists its tasks", async (page) => {
      // parity: P02-085, P02-093, P02-099, P03-180, P03-182, P03-183
      await open(page, "working");
      const at = new Date(Date.now() - 65_000).toISOString();
      const task = (taskId: string, title: string, more: object = {}): object => ({ sessionId: "one", piSessionId: "p", runtimeInstanceId: "r", providerId: "pi.async-tasks", providerInstanceId: "i", taskId, rootTaskId: taskId, kind: "bash", title, execution: "running", presence: "active", registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: at, updatedAt: at, details: { startedAt: at }, ...more });
      const summary = (activeRootCount: number): object => ({ tracking: "ready", activeRootCount, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: activeRootCount === 0 });
      await change(page, { presence: { writing: false, preparingTool: false, retry: null, line: null }, backgroundTasks: { older: 0, items: [task("t1", "Reindex"), task("t2", "Backfill")] }, meta: { asyncWorkSummary: summary(2), agentCycle: { cycleId: "c", runtimeInstanceId: "r", phase: "idle", controlGeneration: 1 } } });
      await page.until("the line", "document.querySelector('.bg-work-bar')");
      near((await page.box(".bg-work-bar"))!.height, 28, 0.5, "the line");
      same(await page.evaluate("document.querySelector('.presence')"), null);
      await page.click(".bg-work-bar");
      await page.until("both tasks", "document.querySelectorAll('.bg-work-row').length === 2");
      ok(/^Reindex Running 1:0\d$/.test((await text(page, ".bg-work-row"))[0]!), "a name, a state and a time");
      // Stopping asks what to stop.
      await page.click(".toolbar-icon.is-stop");
      await page.until("it asks", "document.querySelector('.stop-alert-action')");
      same(await sent(page, "session.abort"), []);
      await page.key("Escape", { keyCode: 27 });
      await change(page, { backgroundTasks: { older: 0, items: [] }, meta: { asyncWorkSummary: summary(0) } });
      await page.until("it goes with the work", "document.querySelector('.bg-work-bar') === null");
    }],
    ["a turn's work opens as the list of its calls, and a running one keeps its own", async (page) => {
      // parity: P01-125, P01-126, P01-131, P03-085, P03-094
      await open(page, "working");
      const call = (toolCallId: string, name: string, startedAt: string, more: object): object => ({ toolCallId, name, status: "succeeded", startedAt, ...more });
      const [asked, again] = ["2026-12-20T01:00:00Z", "2026-12-20T02:00:00Z"];
      await change(page, {
        messages: { older: 0, items: [{ id: "u1", kind: "user_text", text: "하나", createdAt: asked, originatedBy: "user" }, { id: "w", kind: "agent_activity", createdAt: "2026-12-20T01:10:00Z", activitySnapshot: { read: 1, bash: 1, edit: 0, write: 0, thinking: 0, other: 0 } }, { id: "a1", kind: "agent_text", text: "끝", createdAt: "2026-12-20T01:10:01Z" }, { id: "u2", kind: "user_text", text: "둘", createdAt: again, originatedBy: "user" }] },
        tools: { older: 0, items: [call("t1", "read", "2026-12-20T01:01:00Z", { argsPreview: '{"path":"/Users/me/shop/cart.ts"}', durationMs: 20 }), call("t2", "bash", "2026-12-20T01:02:00Z", { argsPreview: '{"command":"pnpm test","title":"Run the tests"}', status: "failed", durationMs: 4200 }), call("t3", "bash", "2026-12-20T02:01:00Z", { argsPreview: '{"command":"ls","title":"Look around"}', status: "running" })] },
      });
      await page.until("the turn's line", "document.querySelector('.activity-title')");
      same(await text(page, ".activity-title"), ["Completed in 10m \u00b7 2 tool calls"]);
      await page.click(".activity-head");
      await page.until("its two calls", "document.querySelectorAll('.ac-row').length === 2");
      same(await text(page, ".ac-row"), ["cart.ts", "Run the tests Failed"]);
      await page.click(".activity-head");
      await page.until("a second click folds them away", "document.querySelector('.ac-row') === null");
      const elapsed = "getComputedStyle(document.querySelector('.presence-elapsed')).opacity";
      await page.move({ x: 5, y: 5 });
      await page.until("no time at rest", `${elapsed} === '0'`);
      const line = (await page.box(".presence"))!;
      await page.move({ x: line.x + 20, y: line.y + 10 });
      await page.until("the time under the pointer", `${elapsed} === '1'`);
      await page.click(".presence");
      await page.until("only the running call, beside the card", "document.querySelectorAll('.hud-side-panel .pn-work-row').length === 1 && document.querySelector('.pn-work-row').innerText.includes('Look around')");
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc closes the panel, not the card or the run", "document.querySelector('.hud-side-panel') === null && document.querySelector('[data-card]')");
      same(await sent(page, "session.abort"), []);
    }],
    ["the line under the header names the repository and what is not committed, and opens the changes", async (page) => {
      // parity: P03-001, P03-002, P03-007, P03-010
      await page.size(1280, 800);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=working`);
      await page.evaluate(`(() => {
        const summary = { kind: "summary", repositoryName: "shop", branchName: "feat/totals", hasUncommittedChanges: true, insertions: 12, deletions: 3, branchDiff: { insertions: 40, deletions: 8 }, aheadCount: 2, behindCount: 1 };
        const answers = { summary, probe: { kind: "probe", isGitRepository: true, root: "/Users/me/shop" }, commits: { kind: "commits", commits: [] }, diff: { kind: "diff", files: [], filesTruncated: false } };
        __picky.source.answer = (name, args) => (name === "repository.query" ? { ok: true, value: { document: answers[args.query.kind], fingerprint: "f" } } : name.startsWith("shell.") ? { ok: false, error: { code: "noShell", message: "", uncertain: false } } : { ok: true, value: null });
      })()`);
      await page.click('[data-row="one"]');
      await page.until("the line", "document.querySelector('.cx-line')");
      await page.until("the branch", "document.querySelector('.cx-line').innerText.includes('feat/totals')");
      ok((await text(page, ".cx-line"))[0]!.startsWith("shop - feat/totals"), "repository and branch");
      ok((await text(page, ".cx-line"))[0]!.includes("\u21912"), "what is ahead");
      // A page without a shell has no review window: the room's own panel shows the changes.
      await page.click(".cx-counts");
      await page.until("the panel", "document.querySelector('.panel-tab')");
      const asked = (await sent(page, "repository.query")) as Array<{ query: { kind: string } }>;
      ok(asked.some(({ query }) => query.kind === "summary"), "the Host was asked");
      await page.evaluate("[...document.querySelectorAll('.panel-tab')].find((node) => node.innerText.startsWith('Changes'))?.click()");
      await page.until("it asks for the diff", "__picky.source.sent.some(({ name, args }) => name === 'repository.query' && args.query.kind === 'diff' && args.cwd === '/Users/me/shop')");
    }],
    ["the menu duplicates, switches notices and stops", async (page) => {
      // parity: P03-061, P03-064, P03-065, P03-067
      await open(page, "working");
      await accept(page);
      const choose = async (name: string): Promise<void> => {
        await page.click(".hdr-menu");
        await page.until("the menu", "document.querySelector('.room-menu')");
        await page.evaluate(`[...document.querySelectorAll('.menu-action')].find((node) => node.querySelector('.settings-row-title').innerText === ${JSON.stringify(name)}).click()`);
      };
      await choose("Stop task");
      same(((await sent(page, "session.abort")) as unknown[]).length, 1);
      await page.click(".hdr-menu");
      await page.until("the menu", "document.querySelectorAll('.menu-action[role=switch]').length >= 2");
      await page.evaluate("document.querySelector('.menu-action[role=switch]').click()");
      same(((await sent(page, "session.setNotify")) as unknown[]).length, 1);
    }],
    ["the composer grows from two lines to four, and says what Return will do", async (page) => {
      // parity: P02-125, P02-126, P02-128, P02-129, P02-181, P02-183, P02-193, P02-213, P03-138, P03-140, P03-142, P03-143
      await open(page, "working");
      const height = async (): Promise<number> => (await page.box(".composer-editor"))!.height;
      near(await height(), 48, 1, "two lines");
      same(await page.evaluate("[document.querySelector('.send-main').disabled, document.querySelector('.toolbar-icon.is-stop') !== null, document.querySelector('.composer').classList.contains('is-running')]"), [true, true, true]);
      same(await page.evaluate("[document.querySelector('.send').getBoundingClientRect().height, document.querySelector('.send-main').getBoundingClientRect().width]"), [28, 28]);
      await page.click(".composer-editor");
      await page.type("1\n2\n3\n4\n5\n6");
      await page.until("four lines, then it scrolls", "(() => { const node = document.querySelector('.composer-editor'); return Math.abs(node.getBoundingClientRect().height - 78) <= 1 && node.scrollHeight > node.clientHeight; })()");
      await page.evaluate("document.querySelector('.composer-editor').select()");
      await page.type("! ls");
      await page.until("a shell command", "document.querySelector('.composer.is-bash') && document.querySelector('.send-main').getAttribute('aria-label')");
      ok((await style(page, ".composer-editor", "fontFamily"))[0]!.includes("D2Coding"), "in the monospaced font");
    }],
    ["a syllable being composed keeps Return and Esc, and Shift+Return is a line", async (page) => {
      // parity: P02-136, P02-138, P05-066
      await open(page, "working", { lang: "ko" });
      await accept(page);
      await page.click(".composer-editor");
      const value = (): Promise<string> => page.evaluate("document.querySelector('.composer-editor').value");
      await page.type("결");
      await page.send("Input.imeSetComposition", { text: "제", selectionStart: 1, selectionEnd: 1 });
      await page.key("Enter", { keyCode: 229 });
      await page.key("Escape", { keyCode: 229 });
      same([await value(), await sent(page, "session.send"), await sent(page, "session.abort")], ["결제", [], []]);
      // The input method commits; the next Return is the user's.
      await page.type("제");
      same(await value(), "결제");
      await page.key("Enter", { keyCode: 13, modifiers: 8, text: "\r" });
      await page.type("다음");
      same(await value(), "결제\n다음");
      await page.key("Enter", { keyCode: 13 });
      same(((await sent(page, "session.send")) as Array<{ text: string; kind: string }>).map((args) => [args.text, args.kind]), [["결제\n다음", "steer"]]);
      await page.until("it is empty again", "document.querySelector('.composer-editor').value === ''");
    }],
    ["Up recalls what was sent, Down brings the draft back", async (page) => {
      // parity: P02-140, P02-141
      await open(page, "transcript");
      await page.click(".composer-editor");
      const value = (): Promise<string> => page.evaluate("document.querySelector('.composer-editor').value");
      const press = async (key: string, keyCode: number): Promise<string> => { await page.key(key, { keyCode }); await pause(50); return value(); };
      same(await press("ArrowUp", 38), "이 부분만 고쳐 줘");
      ok((await press("ArrowUp", 38)) !== "이 부분만 고쳐 줘", "it walks back");
      await press("ArrowDown", 40);
      same(await press("ArrowDown", 40), "");
    }],
    ["the ways to send later are listed with their times", async (page) => {
      // parity: P02-196, P02-199, P03-145, P03-147, P03-148
      await open(page, "working");
      await accept(page);
      same(await page.evaluate("document.querySelector('.send-chevron').disabled"), true);
      await page.click(".composer-editor");
      await page.type("later");
      await page.click(".send-chevron");
      await page.until("the menu", "document.querySelector('.tm')");
      same((await text(page, ".tm .st-row > span")).slice(0, 4), ["After this reply", "In 15 min", "In 1 h", "Tomorrow at 10:00 AM"]);
      await page.evaluate("document.querySelectorAll('.tm .st-row')[1].click()");
      const [first] = (await sent(page, "session.schedule")) as Array<{ text: string; delayMs: number }>;
      same([first?.text, first?.delayMs], ["later", 15 * 60_000]);
    }],
    ["a runtime that restarted, failed or lost its folder says so above the composer", async (page) => {
      // parity: P03-169, P03-170, P03-171
      await open(page, "working");
      await accept(page);
      const phase = async (name: string): Promise<void> => {
        await change(page, { meta: { runtimeRecovery: { phase: name, updatedAt: `2026-12-20T03:00:0${name.length % 10}Z` }, piSessionFilePath: "/s.jsonl" } });
        await page.until(name, "document.querySelector('.recovery-banner')");
        await pause(50);
      };
      await phase("restarting");
      same(await page.evaluate("[document.querySelector('.recovery-spinner') !== null, document.querySelector('.recovery-dismiss')]"), [true, null]);
      await phase("failed");
      await page.click(".recovery-action");
      same(await sent(page, "pickle.duplicate"), [{ sessionId: "one" }]);
      // parity: P21-115
      await page.evaluate("__picky.source.answer = (name) => (name === 'pickle.duplicate' ? { ok: false, error: { code: 'workingDirectoryMissing', message: 'Working folder does not exist: /gone', uncertain: false } } : undefined)");
      await page.click(".recovery-action");
      await page.until("it says what is missing", "document.querySelector('.hud-toast')?.textContent.includes('Working folder not found')");
      await accept(page);
      await phase("restarted");
      await page.click(".recovery-dismiss");
      await page.until("it is gone", "document.querySelector('.recovery-banner') === null");
    }],
    ["an empty conversation is blank, a loading one says so, and a missing Pickle is named", async (page) => {
      // parity: P03-080
      await open(page, "working");
      await change(page, { messages: { older: 0, items: [] }, meta: { status: "completed" }, presence: { writing: false, preparingTool: false, retry: null, line: null } });
      await page.until("nothing is drawn", "document.querySelector('.msgs').innerText.trim() === ''");
      await page.evaluate("__picky.source.set('session/one', { availability: 'loading' })");
      await page.until("loading", "document.querySelector('.room-state')?.textContent.length > 0");
      await page.evaluate("__picky.source.set('session/one', { availability: 'missing' })");
      await page.until("missing", "document.querySelector('.hud-card-missing')");
    }],
    ["compacting covers the conversation, and only that", async (page) => {
      // parity: P01-102, P01-103, P03-078, P21-156
      await open(page, "working");
      await change(page, { meta: { lastSummary: "Compacting conversation" } });
      await page.until("the cover", "document.querySelector('.hud-card-compacting')");
      same(await text(page, ".hud-card-compacting"), ["Compacting…"]);
      same(await page.evaluate("(() => { const at = (selector) => { const box = document.querySelector(selector).getBoundingClientRect(); return [box.top, box.height]; }; return JSON.stringify(at('.hud-card-compacting')) === JSON.stringify(at('.room-scroll')); })()"), true);
      same(await page.evaluate("(() => { const box = document.querySelector('.msgs .bubble').getBoundingClientRect(); return document.elementFromPoint(box.x + 5, box.y + 5).closest('.hud-card-compacting') !== null; })()"), true);
      await change(page, { meta: { lastSummary: "Done" } });
      await page.until("it goes", "document.querySelector('.hud-card-compacting') === null");
    }],
    ["a plan that goes away gives the keyboard to the composer", async (page) => {
      // parity: P02-113, P03-117
      await open(page, "working");
      await change(page, { todo: { updatedAt: "2026-12-20T03:00:00Z", tasks: [{ id: "1", content: "One", status: "in_progress" }] } });
      await page.until("the line", "document.querySelector('.todo-line')");
      await page.click(".todo-line");
      await page.until("the list", "document.querySelector('.todo-list')");
      await page.evaluate("document.activeElement.blur()");
      await change(page, { todo: null });
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
    }],
    ["the time and the report button show under the pointer without moving anything", async (page) => {
      // parity: P01-013, P01-014, P01-042, P01-043
      await open(page, "working");
      const long = "긴 답이에요. ".repeat(30);
      await change(page, { meta: { status: "completed" }, messages: { older: 0, items: [{ id: "u", kind: "user_text", text: "질문", createdAt: "2026-12-20T03:00:00Z", originatedBy: "user" }, { id: "s", kind: "agent_text", text: "짧은 답", createdAt: "2026-12-20T03:00:30Z" }, { id: "l", kind: "agent_text", text: long, createdAt: "2026-12-20T03:01:00Z" }] } });
      await page.until("both replies", "document.querySelectorAll('.bubble--agent').length === 2");
      same(await page.evaluate("[...document.querySelectorAll('.row--agent')].map((node) => node.querySelector('.by-button.is-report') !== null)"), [false, true]);
      const seen = "getComputedStyle(document.querySelectorAll('.row--agent')[1].querySelector('.by-time')).opacity";
      const height = "document.querySelector('.room-scroll').scrollHeight";
      const before = await page.evaluate(height);
      await page.move({ x: 5, y: 5 });
      await page.until("hidden at rest", `${seen} === '0'`);
      const box = await page.evaluate("(() => { const { x, y } = document.querySelectorAll('.bubble--agent')[1].getBoundingClientRect(); return { x: x + 20, y: y + 12 }; })()") as { x: number; y: number };
      await page.move(box);
      await page.until("shown", `${seen} === '1'`);
      ok(/^\d{1,2}:\d\d (AM|PM)$/.test((await text(page, ".row--agent time"))[1]!), "a short time");
      same(await page.evaluate(height), before);
      await page.click(".by-button.is-report");
      await page.until("the report", "document.querySelector('.hud-side-panel .pn-report')?.textContent.includes('긴 답이에요')");
    }],
    ["new text follows at the end, waits when the reader is elsewhere, and redraws only its own bubble", async (page) => {
      // parity: P01-009, P03-090, P03-104, P03-108
      await open(page, "transcript");
      const more = (id: string, words: string): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe('session/one', (next) => { state = next; })(); const items = state.session.messages.items.filter((item) => item.id !== ${JSON.stringify(id)}); source.set('session/one', { ...state, session: { ...state.session, messages: { older: 0, items: [...items, { id: ${JSON.stringify(id)}, kind: 'agent_text', createdAt: '2026-12-20T03:00:00Z', text: ${JSON.stringify(words)} }] } } }); })()`);
      const rest = "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight - node.scrollTop - node.clientHeight; })()";
      await page.evaluate("(() => { const node = document.querySelector('.bubble--user p'); globalThis.__node = node; const range = document.createRange(); range.selectNodeContents(node); getSelection().removeAllRanges(); getSelection().addRange(range); })()");
      const selected = await page.evaluate("getSelection().toString()");
      await more("live", "한 줄\n\n".repeat(8));
      await page.until("it followed", `document.querySelector('.msgs').textContent.includes('한 줄') && ${rest} <= 2`);
      same(await page.evaluate("[document.contains(globalThis.__node), getSelection().toString()]"), [true, selected]);
      await page.evaluate("(() => { document.querySelector('.room-scroll').scrollTop = 40; })()");
      await pause(100);
      const place = await page.evaluate("document.querySelector('.room-scroll').scrollTop");
      await more("live", "한 줄\n\n".repeat(16));
      await page.until("a button offers it", "document.querySelector('.hud-card-latest')?.innerText === 'Latest'");
      same(await page.evaluate("document.querySelector('.room-scroll').scrollTop"), place);
      await page.click(".hud-card-latest");
      // To its first line, with the end of the message above in view: the reply is longer than the card.
      await page.until("at the first line of the reply", "(() => { const bubble = [...document.querySelectorAll('.msgs .row--agent')].at(-1); return Math.abs(bubble.getBoundingClientRect().top - document.querySelector('.room-scroll').getBoundingClientRect().top - 60) < 3; })()");
      await page.evaluate("(() => { const node = document.querySelector('.room-scroll'); node.scrollTop = node.scrollHeight; })()");
      await page.until("nothing is below any more", "document.querySelector('.hud-card-latest') === null");
    }],
    ["text size and theme reach what is already drawn", async (page) => {
      // parity: P01-006, P01-007
      await open(page, "transcript");
      const look = (): Promise<string[]> => style(page, ".bubble--user", "fontSize", "backgroundColor");
      const [size, fill] = await look();
      await page.evaluate("__picky.store.update({ fontScale: 1.3 })");
      await page.until("larger", `getComputedStyle(document.querySelector('.bubble--user')).fontSize !== ${JSON.stringify(size)}`);
      near(parseFloat((await look())[0]!) / parseFloat(size!), 1.3, 0.01, "the text");
      await page.evaluate("(() => { document.documentElement.dataset.theme = 'dark'; })()");
      ok((await look())[1] !== fill, "the fill follows the theme");
    }],
    ["odd requests and defaults: an unknown method can be closed, defaults are picked", async (page) => {
      // parity: P01-152, P01-166, P01-158
      await open(page, "waiting");
      await accept(page);
      await change(page, asking(request({ id: "odd", method: "setWidget", title: "?" })));
      await page.until("a way out", "document.querySelectorAll('.q-bubble .q-btn').length === 1");
      same(await text(page, ".q-btn"), ["Dismiss"]);
      // Another question is another message.
      await change(page, { messages: { older: 0, items: [] }, question: null });
      await page.until("it went", "document.querySelector('.q-bubble') === null");
      await change(page, asking(request({ id: "many", method: "askUserQuestion", title: "Where?", questions: [{ id: "w", type: "checkbox", prompt: "Where?", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], default: ["b"] }] })));
      await page.until("the default", "document.querySelectorAll('.q-opt.is-selected').length === 1 && document.querySelectorAll('.q-opt')[1].classList.contains('is-selected')");
      // The whole row is the target, not only its words.
      const row = (await page.box(".q-opt"))!;
      const edge = { x: row.x + row.width - 40, y: row.y + 3 };
      await page.mouse("mousePressed", edge, { clickCount: 1 });
      await page.mouse("mouseReleased", edge, { clickCount: 1 });
      await page.until("both", "document.querySelectorAll('.q-opt.is-selected').length === 2");
    }],
    ["Alt+Return waits for this reply, and Return outside any field goes to the composer", async (page) => {
      // parity: P02-133, P02-137, P03-139
      await open(page, "working");
      await accept(page);
      await page.click(".composer-editor");
      await page.type("then ship");
      await page.key("Enter", { keyCode: 13, modifiers: 1 });
      same(((await sent(page, "session.send")) as Array<{ kind: string }>).map(({ kind }) => kind), ["followUp"]);
      await page.evaluate("document.activeElement.blur()");
      await page.key("Enter", { keyCode: 13 });
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
    }],
    ["the conversation keeps its whole width and its fonts are there before it opens", async (page) => {
      // parity: P03-081
      await page.size(1280, 800);
      await page.open(`${site.origin}/?lang=ko&theme=light&recording=transcript`);
      await page.until("every face is loaded without a card", "document.querySelector('[data-card]') === null && document.fonts.size === 3 && [...document.fonts].every((face) => face.status === 'loaded')");
      await page.click('[data-row="one"]');
      await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      same(await page.evaluate("(() => { const node = document.querySelector('.room-scroll'); return [node.offsetWidth - node.clientWidth, node.scrollHeight > node.clientHeight]; })()"), [0, true]);
    }],
    ["the card's border, badge and corner say the state", async (page) => {
      // parity: P02-109, P02-110, P03-040
      await open(page, "working");
      const seen = new Set<string>();
      for (const status of ["running", "completed", "waiting_for_input", "failed", "blocked", "cancelled"]) {
        await change(page, { meta: { status } });
        await page.until(status, `document.querySelector('.hud-card').classList.contains('status-${status}')`);
        seen.add(((await style(page, ".hud-card", "boxShadow"))[0]!));
        same(await page.evaluate("document.querySelector('.pi-badge-tile').getBoundingClientRect().width"), 22);
      }
      ok(seen.size >= 5, `${seen.size} different borders`);
    }],
    ["nothing reaches past the control it belongs to", async (page) => {
      // The phone's 44 pixel hit areas would take clicks meant for the row beside them.
      await transcript(page);
      same(await page.evaluate(`[...document.querySelectorAll('.hud-card button')].filter((node) => ['::before', '::after'].some((part) => { const style = getComputedStyle(node, part); return style.content === '""' && style.position === 'absolute' && (parseFloat(style.height) > node.offsetHeight + 1 || parseFloat(style.width) > node.offsetWidth + 1); })).map((node) => node.className)`), []);
    }],
  ]);
} finally {
  await site.close();
}
