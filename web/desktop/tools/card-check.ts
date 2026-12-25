#!/usr/bin/env tsx
/** The conversation card in a real browser, on recorded states. `pnpm --dir web/desktop run check:card [name part ...]`. */
import type { CommandName } from "../../client-core/src/page/protocol";
import type { Rect } from "../src/dock/layout";
import { serveRecordings } from "./browser.mjs";
import { near, ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const AREA = { width: 1280, height: 800 };
const CTRL = 2;
const SHIFT = 8;
const row = (id: string): string => `[data-row="${id}"]`;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (page: Page, name: CommandName): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
const card = (page: Page): Promise<string | null> => page.evaluate("document.querySelector('[data-card]')?.dataset.card ?? null");
const topic = (page: Page, name: string, change: string): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe(${JSON.stringify(name)}, (next) => { state = next; })(); source.set(${JSON.stringify(name)}, ((state) => (${change}))(state)); })()`);

async function open(page: Page, id?: string): Promise<void> {
  await page.size(AREA.width, AREA.height);
  await page.open(`${site.origin}/?lang=en&theme=light&recording=conversation`);
  await page.move({ x: 5, y: 5 });
  if (id === undefined) return;
  await page.click(row(id));
  await page.until("the conversation is there", `document.querySelector('[data-card="${id}"] .msgs')`);
}
const scroll = (page: Page): Promise<{ top: number; rest: number }> => page.evaluate("(() => { const node = document.querySelector('.room-scroll'); return { top: node.scrollTop, rest: node.scrollHeight - node.scrollTop - node.clientHeight }; })()");
const atEnd = (page: Page): Promise<void> => page.until("the end is in view", "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight > node.clientHeight && node.scrollHeight - node.scrollTop - node.clientHeight <= 2; })()");

try {
  await runChecks("card", [
    ["the card opens beside the dock with the header, the conversation and the keyboard in the composer", async (page) => {
      // parity: P02-105, P02-131, P03-039, P03-054, P03-098, P05-049, P05-052, P05-053
      await open(page, "one");
      const [box, dock] = [await page.box("[data-card]"), await page.box(".dock")] as Rect[];
      same([box!.x + box!.width + 10, box!.y, box!.width], [dock!.x, dock!.y, 446]);
      near(box!.height, 800 - 160 - 32 - 24, 0.05, "as tall as the screen leaves");
      same(await page.evaluate("[document.querySelector('.hdr-title').textContent, document.querySelector('.hdr-status').textContent, document.querySelector('.ctx-label').textContent]"), ["결제 모듈 리팩터", "Done", "42%"]);
      await page.until("the composer has the keyboard", "document.activeElement?.matches('.composer-editor')");
      await atEnd(page);
      same(await page.evaluate("document.querySelectorAll('.msgs')[0].textContent.includes('12번째 답이에요')"), true);
      same(await sent(page, "session.markRead"), [{ sessionId: "one" }]);
      same(await sent(page, "ui.openCard"), [{ sessionId: "one", display: "browser" }]);
      await page.click(".hud-card-close");
      await page.until("it closed", "document.querySelector('[data-card]') === null");
      same(await sent(page, "ui.closeCard"), [{ sessionId: "one", display: "browser" }]);
    }],
    ["every letter comes from the fonts the page brings, never from the system's", async (page) => {
      await open(page, "one");
      const { root } = await page.send("DOM.getDocument", { depth: 0 }) as { root: { nodeId: number } };
      await page.send("CSS.enable");
      const fonts = async (selector: string): Promise<Array<{ familyName: string; isCustomFont: boolean }>> => {
        const { nodeId } = await page.send("DOM.querySelector", { nodeId: root.nodeId, selector }) as { nodeId: number };
        const { fonts: used } = await page.send("CSS.getPlatformFontsForNode", { nodeId }) as { fonts: Array<{ familyName: string; isCustomFont: boolean }> };
        return used.map(({ familyName, isCustomFont }) => ({ familyName, isCustomFont }));
      };
      for (const selector of [".hdr-title", `${row("two")} .dock-title`, ".dock-group-name", ".hdr-status"]) same(await fonts(selector), [{ familyName: "Pretendard Variable", isCustomFont: true }]);
      await page.evaluate("(() => { const code = document.querySelector('.msgs code'); code.textContent = 'const 합계 = 12;'; })()");
      await page.evaluate("document.fonts.ready.then(() => true)");
      same(await fonts(".msgs code"), [{ familyName: "D2Coding", isCustomFont: true }]);
    }],
    ["Return sends what was typed, and a refusal gives it back", async (page) => {
      // parity: P02-135, P02-136, P02-185, P02-187, P03-138
      await open(page, "one");
      await page.type("Check the total");
      await page.key("Enter", { keyCode: 13, modifiers: SHIFT, text: "\r" });
      await page.type("again");
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "Check the total\nagain");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("it was sent", "__picky.source.sent.some(({ name }) => name === 'session.send')");
      same(await sent(page, "session.send"), [{ sessionId: "one", text: "Check the total\nagain", kind: "followUp" }]);
      // The recording refuses everything.
      await page.until("the text came back", "document.querySelector('.composer-editor').value === 'Check the total\\nagain'");
      ok(await page.evaluate("document.querySelector('.composer-note.is-error') !== null"), "and the reason shows");
      // A running Pickle is steered.
      await page.evaluate("__picky.source.answer = (name) => (name === 'session.send' ? { ok: true, value: null } : undefined)");
      await page.click(row("two"));
      await page.until("two is open", "document.querySelector('[data-card=two] .msgs')");
      await page.type("Faster");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("sent", "__picky.source.sent.filter(({ name }) => name === 'session.send').length === 2");
      same((await sent(page, "session.send"))[1], { sessionId: "two", text: "Faster", kind: "steer" });
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
    }],
    ["a mark that arrives while the card is open is read at once; one on a closed card stays", async (page) => {
      // parity: P05-042
      await open(page, "two");
      same(await sent(page, "session.markRead"), []);
      await topic(page, "dock", "{ ...state, rows: { ...state.rows, two: { ...state.rows.two, unread: true }, four: { ...state.rows.four, unread: true } } }");
      await page.until("it was read", "__picky.source.sent.some(({ name }) => name === 'session.markRead')");
      same(await sent(page, "session.markRead"), [{ sessionId: "two" }]);
    }],
    ["a conversation opens at its end, wherever it was left, and never shows another part first", async (page) => {
      // parity: P03-098, P03-100, P05-054
      await open(page);
      // What each frame shows from the click on, until the conversation is visible.
      await page.evaluate(`(() => {
        globalThis.__frames = [];
        const look = () => {
          const scroll = document.querySelector(".room-scroll");
          const shown = scroll?.querySelector(".msgs");
          if (shown && getComputedStyle(shown).visibility === "visible") globalThis.__frames.push(Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight));
          if (globalThis.__frames.length < 12) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      })()`);
      await page.click(row("one"));
      await page.until("a dozen frames were drawn", "globalThis.__frames.length === 12");
      same(await page.evaluate("globalThis.__frames.filter((rest) => rest > 2)"), []);
      await page.until("the end counts as read", "__picky.positions.get('one') === 'a11'");
      await page.evaluate("(() => { document.querySelector('.room-scroll').scrollTop = 300; })()");
      await pause(100);
      await page.click(".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click(row("one"));
      await page.until("open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      await atEnd(page);
    }],
    ["unread replies open at the first line of the newest one, with the end of the message above in view", async (page) => {
      // parity: P03-099, P03-103
      await open(page);
      const long = "A line of the answer.\\n\\n".repeat(40);
      await topic(page, "session/one", `{ ...state, session: { ...state.session, messages: { older: 0, items: [...state.session.messages.items, { id: 'note', kind: 'agent_text', createdAt: '2026-05-04T00:00:00Z', text: 'A short note' }, { id: 'long', kind: 'agent_text', createdAt: '2026-05-04T00:01:00Z', text: 'First line. ${long}' }, { id: 'thought', kind: 'agent_thinking', createdAt: '2026-05-04T00:02:00Z', text: 'hm' }] } } }`);
      await page.evaluate("__picky.positions.set('one', 'a11')");
      await page.click(row("one"));
      await page.until("it is shown", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
      const lead = await page.evaluate("(() => { const bubble = [...document.querySelectorAll('.msgs p')].find((node) => node.textContent.startsWith('First line.')); return bubble.getBoundingClientRect().top - document.querySelector('.room-scroll').getBoundingClientRect().top; })()");
      ok(lead > 55 && lead < 90, `its first line is ${lead} below the top`);
      ok((await scroll(page)).rest > 100, "the end is not in view");
      same(await page.evaluate("__picky.positions.get('one')"), "a11");
    }],
    ["Esc stops a run and otherwise closes, Ctrl+W closes, and the composer keeps its card", async (page) => {
      // parity: P02-145, P02-214, P05-063, P05-064, P05-066
      await open(page, "two");
      await page.evaluate("__picky.source.answer = (name) => (name === 'session.abort' ? { ok: true, value: null } : undefined)");
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
      await page.key("Escape", { keyCode: 27 });
      await pause(50);
      same([await sent(page, "session.abort"), await card(page)], [[{ sessionId: "two", scope: "all" }], "two"]);
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      await page.until("Ctrl+W closed it", "document.querySelector('[data-card]') === null");
      await page.click(row("one"));
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
      await page.key("Escape", { keyCode: 27 });
      await pause(50);
      same(await card(page), "one");
      await page.evaluate("document.activeElement.blur()");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      same(await page.evaluate("document.activeElement.matches('.composer-editor')"), true);
      await page.evaluate("document.activeElement.blur()");
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc closed it", "document.querySelector('[data-card]') === null");
    }],
    ["Ctrl with a number or a bracket opens Pickles, and holding it for a second shows the numbers", async (page) => {
      // parity: P04-043, P04-051, P04-052, P05-068, P05-069, P05-070, P05-078, P05-080
      await open(page);
      const digit = (n: number): Promise<void> => page.key(String(n), { code: `Digit${n}`, keyCode: 48 + n, modifiers: CTRL });
      await digit(4);
      await page.until("the fourth opened", "document.querySelector('[data-card]')?.dataset.card === 'four'");
      await digit(4);
      await page.until("and closed", "document.querySelector('[data-card]') === null");
      await digit(7);
      same(await card(page), null);
      await page.evaluate("__picky.store.update({ collapsed: { group: true } })");
      await digit(2);
      await page.until("folded members have no number", "document.querySelector('[data-card]')?.dataset.card === 'four'");
      for (const id of ["one", "two", "three"]) {
        await page.key("}", { code: "BracketRight", keyCode: 221, modifiers: CTRL | SHIFT });
        await page.until(`${id} is next`, `document.querySelector('[data-card]')?.dataset.card === '${id}'`);
      }
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      await page.move({ x: 5, y: 5 });
      const held = { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 };
      await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...held, modifiers: CTRL });
      await pause(700);
      same(await page.evaluate("document.querySelectorAll('.shortcut-badge').length"), 0);
      await page.until("the numbers show", "document.querySelectorAll('.shortcut-badge').length === 2 && document.querySelector('.dock.is-expanded')");
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...held });
      await page.until("and go", "document.querySelectorAll('.shortcut-badge').length === 0");
    }],
    ["Ctrl with + - 0 scales the text and the dock with it, between 90% and 130%", async (page) => {
      // parity: P05-018, P19-050, P21-023, P21-024
      await open(page, "one");
      const sizes = (): Promise<[string, number]> => page.evaluate(`[getComputedStyle(document.querySelector('.hdr-title')).fontSize, document.querySelector('${row("two")}').getBoundingClientRect().height]`);
      const press = (key: string, code: string): Promise<void> => page.key(key, { code, modifiers: CTRL });
      same(await sizes(), ["14px", 28]);
      for (let step = 0; step < 5; step += 1) await press("=", "Equal");
      await page.until("130%", "__picky.store.state.value.fontScale === 1.3");
      same(await sizes(), ["18.2px", 37]);
      await press("0", "Digit0");
      for (let step = 0; step < 3; step += 1) await press("-", "Minus");
      await page.until("90%", "__picky.store.state.value.fontScale === 0.9");
      // Rows never get lower than they are at 100%.
      same(await sizes(), ["12.6px", 28]);
    }],
    ["Alt+Up takes the queued messages back into the composer, after what is there", async (page) => {
      // parity: P02-142
      await open(page, "two");
      await topic(page, "session/two", "{ ...state, session: { ...state.session, queue: { ...state.session.queue, followUps: { older: 0, items: [{ id: 'q1', text: 'first', enqueuedAt: '2026-05-04T00:00:00Z' }, { id: 'q2', text: 'second', enqueuedAt: '2026-05-04T00:00:01Z' }] } } } }");
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
      await page.type("mine");
      await page.evaluate("__picky.source.answer = (name) => (name === 'session.queue.clear' ? { ok: true, value: null } : undefined)");
      await page.key("ArrowUp", { keyCode: 38, modifiers: 1 });
      await page.until("they are back", "document.querySelector('.composer-editor').value === 'mine\\n\\nfirst\\n\\nsecond'");
      same(await sent(page, "session.queue.clear"), [{ sessionId: "two", kind: "all" }]);
      // What cannot come back whole stays in the queue.
      await topic(page, "session/two", "{ ...state, session: { ...state.session, queue: { ...state.session.queue, followUps: { older: 0, items: [{ id: 'q3', text: 'shortened', cut: true, fullHash: 'h', enqueuedAt: '2026-05-04T00:00:00Z' }] } } } }");
      await page.key("ArrowUp", { keyCode: 38, modifiers: 1 });
      await pause(100);
      same((await sent(page, "session.queue.clear")).length, 1);
    }],
    ["arming a Pickle closes the card, marks its row, and disarming does not", async (page) => {
      // parity: P04-034, P04-035, P05-055, P05-074
      await open(page, "one");
      await page.key("k", { code: "KeyK", keyCode: 75, modifiers: CTRL });
      await pause(50);
      same(await sent(page, "ui.toggleArmed"), [{ sessionId: "one", sticky: false }]);
      await topic(page, "ui", "{ ...state, armedTarget: { sessionId: 'one', sticky: true, revision: 1 } }");
      await page.until("the card went", "document.querySelector('[data-card]') === null");
      same(await page.evaluate(`(() => { const node = document.querySelector('${row("one")}'); return [node.classList.contains("is-armed"), node.querySelector("[data-face]").dataset.face, node.querySelector(".dock-row-accessory svg") !== null]; })()`), [true, "picky", true]);
      await page.click(row("one"));
      await page.until("open again", "document.querySelector('[data-card=one]')");
      await topic(page, "ui", "{ ...state, armedTarget: null }");
      await pause(100);
      same(await card(page), "one");
    }],
    ["requests open and close cards on this display only, also before the Pickle is there, and a removed Pickle takes its card along", async (page) => {
      // parity: P04-053, P04-054, P05-046, P05-047, P05-048, P05-056, P07-192
      await open(page);
      const request = (action: "open" | "close", id: string, revision: number, display?: string): Promise<void> => topic(page, "ui", `{ ...state, cardRequest: { action: '${action}', sessionId: '${id}', revision: ${revision}${display ? `, display: '${display}'` : ""} } }`);
      await request("open", "one", 1, "another");
      await pause(50);
      same(await card(page), null);
      await page.click(".dock-notch");
      await page.until("minimized", "document.querySelector('.dock-minimized')");
      await request("open", "late", 2);
      await page.until("the dock is back", "document.querySelector('.dock')");
      same(await card(page), null);
      await topic(page, "dock", "{ ...state, entries: [...state.entries, { kind: 'session', id: 'late' }], rows: { ...state.rows, late: { ...state.rows.one, id: 'late', title: 'Late' } } }");
      await page.until("its card opened with it", "document.querySelector('[data-card]')?.dataset.card === 'late'");
      await request("close", "one", 3);
      await pause(50);
      same(await card(page), "late");
      await topic(page, "dock", "{ ...state, entries: state.entries.filter((entry) => entry.id !== 'late'), rows: Object.fromEntries(Object.entries(state.rows).filter(([id]) => id !== 'late')) }");
      await page.until("it went with the Pickle", "document.querySelector('[data-card]') === null");
      // The same Pickle coming back later does not open by itself.
      await topic(page, "dock", "{ ...state, entries: [...state.entries, { kind: 'session', id: 'late' }], rows: { ...state.rows, late: { ...state.rows.one, id: 'late', title: 'Late' } } }");
      await pause(100);
      same(await card(page), null);
    }],
    ["archiving a Pickle with work running asks how, and offers to undo", async (page) => {
      // parity: P05-057, P05-058, P05-187
      await open(page, "one");
      await page.evaluate("__picky.source.answer = (name, args) => (name !== 'session.archive' ? undefined : args.mode ? { ok: true, value: null } : { ok: false, error: { code: 'archive_mode_required', message: '', uncertain: false } })");
      await page.click(".hdr-archive");
      await page.until("it asked", "document.querySelector('.hud-dialog')");
      same(await page.evaluate("[document.querySelector('.hud-dialog h2').textContent, ...[...document.querySelectorAll('.hud-dialog button')].map((button) => button.textContent)]"), ["Archive 결제 모듈 리팩터?", "Cancel", "Stop and archive", "Archive without stopping"]);
      same(await card(page), "one");
      await page.evaluate("document.querySelector('.hud-dialog .is-danger').click()");
      await page.until("undo is offered", "document.querySelector('.hud-toast button')");
      same(await sent(page, "session.archive"), [{ sessionId: "one" }, { sessionId: "one", mode: "stopThenArchive" }]);
      await page.until("the card closed", "document.querySelector('[data-card]') === null");
      const box = await page.box(".hud-toast");
      same([box.x + box.width, box.y + box.height], [AREA.width - 34, AREA.height - 34]);
      same(await page.evaluate("document.querySelector('.hud-toast').textContent"), "Pickle archived결제 모듈 리팩터Undo");
      await page.click(".hud-toast button");
      same(await sent(page, "session.restore"), [{ sessionId: "one" }]);
      await page.click(row("two"));
      await page.until("two is open", "document.querySelector('[data-card=two] .hdr-archive')");
      await page.click(".hdr-archive");
      await page.until("it asked again", "document.querySelector('.hud-dialog')");
      await page.evaluate("document.querySelector('.hud-dialog .is-primary').click()");
      await page.until("undo is offered again", "document.querySelector('.hud-toast button')");
      await pause(5_000);
      same(await page.evaluate("document.querySelector('.hud-toast') !== null"), true);
      await page.until("and goes after 6 s", "document.querySelector('.hud-toast') === null", 2_000);
    }],
    ["the free corner resizes the card in steps of 8 and a double click undoes it", async (page) => {
      // parity: P04-125, P05-171, P05-172, P05-174, P05-175, P05-176
      await open(page, "one");
      const before = await page.box("[data-card]");
      const corner = await page.centre(".hud-card-resize");
      same(corner, { x: before.x + 4, y: before.y + before.height - 4 });
      await page.drag(corner, { x: corner.x - 50, y: corner.y - 100 });
      await page.mouse("mouseReleased", { x: corner.x - 50, y: corner.y - 100 });
      await pause(50);
      const after = await page.box("[data-card]");
      same([after.width, after.height, after.x + after.width], [496, 488, before.x + before.width]);
      await page.click(row("two"));
      await page.until("two is open", "document.querySelector('[data-card=two]')");
      same((await page.box("[data-card]")).width, 496);
      const now = await page.centre(".hud-card-resize");
      await page.click(now);
      await page.mouse("mousePressed", now, { clickCount: 2 });
      await page.mouse("mouseReleased", now, { clickCount: 2 });
      await page.until("the default is back", "document.querySelector('[data-card]').getBoundingClientRect().width === 446");
    }],
  ]);
} finally {
  await site.close();
}
