#!/usr/bin/env tsx
/** The dock's small print: timings, stuck states, and motion that is turned off. `pnpm --dir web/desktop run check:dock-parts [name part ...]`. */
import { has, media, open, pause, press, sent, site, text } from "./card-kit";
import { ok, runChecks, same, type Page } from "./checks";

const mouse = (page: Page, type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number): Promise<unknown> => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const expanded = "document.querySelector('.dock').classList.contains('is-expanded')";
/** The dock alone. */
async function dock(page: Page, recording = "conversation"): Promise<void> {
  await open(page, {}, { recording });
  await press(page, ".hud-card-close");
  await page.until("the card is closed", "document.querySelector('[data-card]') === null");
  await page.move({ x: 5, y: 5 });
  await page.until("at rest", `!${expanded}`);
}
const wide = async (page: Page): Promise<void> => {
  await page.move(await page.centre(".dock-utilities"));
  await page.until("open", `${expanded} && document.querySelector('.dock-shell').getAnimations().length === 0`);
};

try {
  await runChecks("dock parts", [
    ["the rail opens in 0.18 s, rows light up in 0.12 s, and nothing moves under Reduce Motion", async (page) => {
      // parity: P04-005, P04-017, P04-101
      await dock(page);
      const times = "(() => { const seconds = (name) => getComputedStyle(document.querySelector(name)).transitionDuration.split(',').map(parseFloat); return [Math.max(...seconds('.dock-shell')), Math.max(...seconds('.dock-row'))]; })()";
      same(await page.evaluate(times), [0.18, 0.12]);
      await media(page, "prefers-reduced-motion", "reduce");
      same((await page.evaluate(times) as number[])[0], 0);
      await wide(page);
      const from = await page.centre('[data-row="four"]');
      const to = await page.centre('[data-row="one"]');
      await mouse(page, "mousePressed", from.x, from.y);
      await mouse(page, "mouseMoved", from.x, from.y - 10);
      await mouse(page, "mouseMoved", from.x, to.y - 12);
      await page.until("it is over the first", "document.querySelector('.dock-list [data-entry]')?.dataset.entry === 'session:four'");
      same(await page.evaluate("[...document.querySelectorAll('[data-entry]')].filter((node) => node.dataset.entry !== 'session:four').flatMap((node) => node.getAnimations()).length"), 0);
      await page.key("Escape", { keyCode: 27 });
      await mouse(page, "mouseReleased", from.x, to.y - 12);
      await media(page, "prefers-reduced-transparency", "reduce");
      ok(/^rgb\(/.test(await page.evaluate("getComputedStyle(document.querySelector('.dock-surface')).backgroundColor") as string), "a solid shell");
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }],
    ["a dock that is put away while it waits to open does not open later", async (page) => {
      // parity: P04-021
      await dock(page);
      await page.move(await page.centre('[data-row="one"]'));
      await pause(60);
      await press(page, ".dock-notch");
      await page.until("away", has(".dock-minimized"));
      await page.move({ x: 5, y: 5 });
      await pause(400);
      await press(page, ".dock-minimized");
      await page.until("back", has(".dock"));
      same(await page.evaluate(expanded), false);
    }],
    ["hover follows what lies under the pointer when rows move, and a menu keeps its row lit", async (page) => {
      // parity: P04-040, P04-058
      await page.size(1280, 420);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=crowded`);
      await page.until("the rows", "document.querySelectorAll('[data-row]').length > 10");
      const first = await page.centre('[data-row="p3"]');
      await page.move(first);
      await page.until("lit", "document.querySelector('[data-row=p3]').matches('[data-hover]')");
      await page.evaluate("(() => { const rows = document.querySelectorAll('[data-row]'); document.querySelector('.dock-list').scrollTop = 4 * (rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top); })()");
      await page.until("another one is under the pointer", "document.querySelectorAll('[data-row][data-hover]').length === 1 && !document.querySelector('[data-row=p3]').matches('[data-hover]')");
      const [lit] = await page.evaluate("[...document.querySelectorAll('[data-row][data-hover]')].map((node) => node.dataset.row)") as string[];
      ok(lit !== undefined, "a row is lit");
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...first, button: "right", buttons: 2, clickCount: 1 });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...first, button: "right", clickCount: 1 });
      await page.until("its menu", has(".hud-menu"));
      await page.move({ x: 5, y: 5 });
      const color = `getComputedStyle(document.querySelector('[data-row=${lit}]')).backgroundColor`;
      await page.until("lit without the pointer", `document.querySelector('[data-row][data-hover]') === null && ${color} !== 'rgba(0, 0, 0, 0)'`);
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed", `document.querySelector('.hud-menu') === null && ${color} === 'rgba(0, 0, 0, 0)'`);
      await page.until("nothing stays lit", "document.querySelector('[data-row][data-hover]') === null");
    }],
    ["a dragged group loses its buttons, and only what is dragged is drawn anew as it moves", async (page) => {
      // parity: P04-094, P04-099, P04-102, P05-207
      await dock(page);
      await wide(page);
      const header = (await page.box('[data-group="group"]'))!;
      const at = { x: header.x + 40, y: header.y + header.height / 2 };
      await page.move(at);
      await page.until("its buttons", has('[data-group="group"] .dock-mini-button'));
      await mouse(page, "mousePressed", at.x, at.y);
      await mouse(page, "mouseMoved", at.x, at.y + 5);
      await mouse(page, "mouseMoved", at.x, at.y + 12);
      await page.until("they are gone", "document.querySelector('.dock-entry.is-moving') && document.querySelector('[data-group=group] .dock-mini-button') === null");
      await pause(300);
      await page.evaluate("(() => { globalThis.__drawn = new Set(); new MutationObserver((list) => { for (const { target } of list) globalThis.__drawn.add((target.closest?.('[data-entry]') ?? target.parentElement?.closest('[data-entry]'))?.dataset.entry ?? 'dock'); }).observe(document.querySelector('.dock-list'), { subtree: true, childList: true, characterData: true, attributes: true }); })()");
      for (let step = 13; step < 18; step += 1) await mouse(page, "mouseMoved", at.x, at.y + step);
      await pause(100);
      same((await page.evaluate("[...globalThis.__drawn]") as string[]).filter((name) => name !== "group:group"), []);
      await page.key("Escape", { keyCode: 27 });
      await mouse(page, "mouseReleased", at.x, at.y + 17);
      same(await sent(page, "dock.moveGroup"), []);
    }],
    ["one New popover serves the dock and its groups, inside the screen", async (page) => {
      // parity: P04-111
      await dock(page);
      await wide(page);
      await press(page, ".dock-utilities .is-new");
      await page.until("the popover", has(".hud-popover"));
      const [popover, shell] = await page.evaluate("['.hud-popover', '.dock-shell'].map((name) => { const { left, right } = document.querySelector(name).getBoundingClientRect(); return [left, right]; })") as number[][];
      ok(popover![1]! <= shell![0]!, "on the inner side");
      await page.move(await page.centre('[data-group="group"]'));
      await page.until("the group's button", has('[data-group="group"] .dock-mini-button'));
      await page.evaluate("[...document.querySelectorAll('[data-group=group] .dock-mini-button')].at(-1).click()");
      await page.until("still one", "document.querySelectorAll('.hud-popover').length === 1");
      await press(page, ".hud-folder-start");
      await page.until("a Pickle of the group", "__picky.source.sent.some(({ name }) => name === 'pickle.create')");
      same((await sent(page, "pickle.create") as Array<{ dockGroupId?: string }>)[0]!.dockGroupId, "group");
    }],
    ["any other folder is asked of the system, for a new Pickle", async (page) => {
      // parity: P05-162
      await open(page, {}, { table: { "shell.chooseFolder": "() => ({ ok: true, value: { path: '/Users/me/fresh' } })" } });
      await press(page, ".dock-utilities .is-new");
      await page.until("the popover", has(".hud-popover"));
      await page.evaluate("[...document.querySelectorAll('.hud-text-button')].find((node) => /folder/i.test(node.innerText)).click()");
      await page.until("a Pickle there", "__picky.source.sent.some(({ name }) => name === 'pickle.create')");
      same([await sent(page, "shell.chooseFolder"), (await sent(page, "pickle.create") as Array<{ cwd: string }>)[0]!.cwd], [[{ use: "newPickle" }], "/Users/me/fresh"]);
    }],
    ["the plan slides in from above without moving the conversation, and the tray's buttons light up", async (page) => {
      // parity: P02-084, P02-112
      await open(page, { todo: { tasks: [{ id: "1", content: "One", status: "in_progress" }, { id: "2", content: "Two", status: "pending" }], updatedAt: "2026-01-01T00:00:00Z" }, artifacts: { older: 0, items: [{ id: "g", kind: "github", title: "Pull", url: "https://github.com/a/b/pull/1", updatedAt: "2026-01-01T00:00:00Z" }] } });
      await page.until("the plan's line", has(".todo-line"));
      const room = "document.querySelector('.room-scroll').getBoundingClientRect().height";
      const before = await page.evaluate(room);
      await press(page, ".todo-line");
      await page.until("the list", has(".todo-list"));
      same([await page.evaluate(room), (await text(page, ".todo-row")).length], [before, 2]);
      await press(page, ".cx-chevron");
      await page.until("the details", has(".cx-tray"));
      await press(page, ".cx-tray");
      await page.until("the tray", has(".pn-artifact-open"));
      const fill = "getComputedStyle(document.querySelector('.pn-artifact')).backgroundColor + getComputedStyle(document.querySelector('.pn-artifact-open')).backgroundColor";
      const rest = await page.evaluate(fill);
      await page.move(await page.centre(".pn-artifact-open"));
      await page.until("lit", `${fill} !== ${JSON.stringify(rest)}`);
    }],
    ["the number of running Pickles sits in the middle of its badge, whichever it is", async (page) => {
      // parity: P04-067
      await dock(page);
      const off: Record<string, number[]> = {};
      for (let count = 2; count <= 10; count += 1) {
        await page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); const ids = Array.from({ length: ${count} }, (_, index) => 'n' + index); const group = state.entries.find(({ kind }) => kind === 'group').group; source.set('dock', { ...state, rows: Object.fromEntries(ids.map((id) => [id, { ...state.rows.two, id, status: 'running' }])), entries: [{ kind: 'group', group: { ...group, isCollapsed: true, memberIds: ids } }] }); })()`);
        await page.until(`${count} running`, `document.querySelectorAll('[data-group=group] svg g[stroke-linecap]').length > 0 && document.querySelector('[data-group=group] .dock-hit').getAttribute('aria-description').includes(${JSON.stringify(String(count))})`);
        off[count] = await page.evaluate("(() => { const digits = document.querySelector('[data-group=group] svg g[stroke-linecap]'); const middle = (node) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return [(left + right) / 2, (top + bottom) / 2]; }; const badge = [...digits.parentElement.children].find((node) => node.matches('circle, rect')); const [own, whole] = [middle(digits), middle(badge)]; return [own[0] - whole[0], own[1] - whole[1]]; })()") as number[];
      }
      ok(Object.values(off).flat().every((distance) => Math.abs(distance) <= 0.5), `off its middle: ${JSON.stringify(off)}`);
    }],
  ]);
} finally {
  await site.close();
}
