#!/usr/bin/env tsx
/**
 * The dock in a real browser: its boxes against the layout policy, and what hovering, clicking and dragging do. Plays recorded
 * states, so no Host is needed. `pnpm --dir web/desktop run check:dock [name part ...]`.
 */
import type { CommandName } from "../../client-core/src/page/protocol";
import { fixedChromeLength, projectDock, railLayout, railSize, withCollapse, type Rect } from "../src/dock/layout";
import { availableRailLength, railFrame } from "../src/hud/placement";
import { DOCK_SIZE_PRESETS, dockMetrics, type DockSide } from "../src/tokens";
import { expectedDockBoxes } from "../src/testing/dock-boxes";
import { REFERENCE_SCENES, referenceScene } from "../src/testing/recordings";
import { serveRecordings } from "./browser.mjs";
import { near, ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const AREA = { width: 1280, height: 800 };
const row = (id: string): string => `[data-row="${id}"]`;
const group = (id: string): string => `[data-group="${id}"]`;

async function open(page: Page, recording = "conversation", area = AREA): Promise<void> {
  await page.size(area.width, area.height);
  await page.open(`${site.origin}/?lang=en&theme=light&recording=${recording}`);
  await page.move({ x: 5, y: 5 });
}

const width = async (page: Page, selector = ".dock-shell"): Promise<number> => (await page.box(selector)).width;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (page: Page, name: CommandName): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
const text = (page: Page, selector: string): Promise<string | null> => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const expanded = (page: Page): Promise<void> => page.until("the dock expanded", "document.querySelector('.dock.is-expanded') && document.querySelector('.dock-shell').getAnimations().length === 0");
async function hoverDock(page: Page, selector = ".dock-utilities"): Promise<void> {
  await page.move(await page.centre(selector));
  await expanded(page);
}

try {
  await runChecks("dock", [
    ["every part of the rail is where the layout policy puts it, at 1x and 2x, for every size, edge, state and text size", async (page) => {
      // parity: P04-001, P04-002, P04-003, P04-022, P04-023, P04-070, P04-103, P04-113, P04-130, P05-110, P05-112, P05-118, P05-119, P05-141, P05-142
      const wrong: string[] = [];
      for (const scale of [1, 2]) {
        await page.size(900, 900, scale);
        for (const fontScale of [1, 1.3]) for (const preset of DOCK_SIZE_PRESETS) for (const side of ["right", "bottom", "left", "top"] as DockSide[]) for (const scene of REFERENCE_SCENES) {
          if (scene === "overflow") continue;
          const metrics = dockMetrics(preset, fontScale);
          const state = referenceScene(scene, side);
          const projection = projectDock(withCollapse(state.dock.entries, {}), Object.keys(state.dock.rows));
          const notices = { alarm: "alarm" in state, mail: "mail" in state };
          const rail = railLayout(projection, side, metrics, 10_000, notices);
          const expected = expectedDockBoxes(projection, side, metrics, notices);
          const name = `${preset[0]}-light-${side === "right" || side === "left" ? "vertical" : "horizontal"}-${scene}`;
          near(expected.length, rail.railLength, 0.001, `${name}: the policy's own sum`);
          await page.open(`${site.origin}/?lang=ko&scale=${fontScale}&edge=${side}&reference=${name}`);
          const actual = await page.evaluate(`(() => {
            const origin = document.querySelector(".dock").getBoundingClientRect();
            const boxOf = (selector) => { const box = document.querySelector(selector)?.getBoundingClientRect(); return box ? { x: box.x - origin.x, y: box.y - origin.y, width: box.width, height: box.height } : null; };
            return { rail: boxOf(".dock"), shell: boxOf(".dock-shell"), parts: ${JSON.stringify([...expected.boxes.keys()])}.map((selector) => [selector, boxOf(selector)]) };
          })()`) as { rail: Rect; shell: Rect; parts: Array<[string, Rect | null]> };
          const compare = (what: string, box: Rect | null, wanted: Rect): void => {
            // CSS lays out in 1/64 px, so a sum of half points is exact.
            if (!box || (["x", "y", "width", "height"] as const).some((key) => wanted[key] >= 0 && Math.abs(box[key] - wanted[key]) > 0.05)) wrong.push(`${name}, ${side}, at ${scale}x, text ${fontScale}: ${what} ${JSON.stringify(box)}, expected ${JSON.stringify(wanted)}`);
          };
          const size = railSize(side, metrics, rail.railLength);
          compare("rail", actual.rail, { x: 0, y: 0, ...size });
          compare("shell", actual.shell, side === "right" || side === "left"
            ? { x: state.expanded || side === "left" ? 0 : metrics.listWidth - metrics.iconColumnWidth, y: 0, width: state.expanded ? metrics.listWidth : metrics.iconColumnWidth, height: size.height }
            : { x: 0, y: state.expanded || side === "top" ? 0 : metrics.horizontalPreviewHeight, width: size.width, height: state.expanded ? size.height : metrics.horizontalCellSide });
          for (const [selector, box] of actual.parts) compare(selector, box, expected.boxes.get(selector)!);
        }
      }
      ok(wrong.length === 0, `${wrong.length} boxes differ\n${wrong.slice(0, 12).join("\n")}`);
    }],
    ["a small screen caps the rail, scrolls only its list, and fades the end that hides rows", async (page) => {
      // parity: P04-104, P04-105, P04-106, P05-096, P05-125, P05-126
      const area = { width: 1000, height: 640 };
      await open(page, "crowded", area);
      const metrics = dockMetrics("medium");
      const available = availableRailLength(area, { side: "right", anchorPercent: 22 });
      const rail = await page.box(".dock");
      near(rail.height, available, 0.05, "rail height");
      near((await page.box(".dock-list")).height, available - fixedChromeLength("right", metrics, true), 0.05, "list viewport");
      const fades = (): Promise<[boolean, boolean]> => page.evaluate("['fades-leading', 'fades-trailing'].map((name) => document.querySelector('.dock-list').classList.contains(name))");
      same(await fades(), [false, true]);
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...(await page.centre(".dock-list")), deltaX: 0, deltaY: 200 });
      await page.until("the list scrolled", "document.querySelector('.dock-list').scrollTop > 100");
      same(await fades(), [true, true]);
      await page.evaluate("document.querySelector('.dock-list').scrollTop = 1e6");
      await page.until("the end fade went", "!document.querySelector('.dock-list').classList.contains('fades-trailing')");
      const notch = await page.box(".dock-notch");
      same([notch.width, notch.height], [28, 14]);
      // Opening a Pickle that is scrolled away brings its row to the middle.
      await page.evaluate("__picky.source.set('ui', { selectedSessionId: null, armedTarget: null, notices: [], cardRequest: { action: 'open', sessionId: 'p15', revision: 1 } })");
      const list = await page.box(".dock-list");
      const apart = `(() => { const box = document.querySelector('${row("p15")}').getBoundingClientRect(); return Math.abs(box.y + box.height / 2 - ${list.y + list.height / 2}); })()`;
      await page.until("p15 is centred", `${apart} < 1`);
    }],
    ["the dock rests at the right edge, 22% down, and stays there while a card opens and closes", async (page) => {
      // parity: P05-083, P05-084, P05-094, P05-102
      await open(page);
      const before = await page.box(".dock");
      const metrics = dockMetrics("medium");
      same(before, railFrame(AREA, { side: "right", anchorPercent: 22 }, { width: metrics.listWidth, height: before.height }));
      same([before.x + before.width, before.y], [AREA.width - 4, 176]);
      const icon = await page.box(`${row("one")} .dock-glyph`);
      await page.click(row("one"));
      await page.until("the card opened", "document.querySelector('[data-card=one]')");
      await expanded(page);
      same(await page.box(".dock"), before);
      same(await page.box(`${row("one")} .dock-glyph`), icon);
    }],
    ["resting on the dock for 0.2 s opens it, leaving for 0.3 s closes it, passing over does neither", async (page) => {
      // parity: P04-013, P04-014, P05-100, P05-101
      await open(page);
      same(await width(page), 36);
      const over = await page.centre(".dock-utilities");
      const icon = { x: AREA.width - 20, y: over.y };
      await page.move(icon);
      await pause(80);
      await page.move({ x: 5, y: 5 });
      await pause(400);
      same(await width(page), 36);
      const timed = async (done: "open" | "close"): Promise<number> => page.evaluate(`new Promise((resolve) => {
        const dock = document.querySelector(".dock");
        const shell = document.querySelector(".dock-shell");
        let from;
        shell.addEventListener(${JSON.stringify(done === "open" ? "hudenter" : "hudleave")}, () => { from = performance.now(); }, { once: true });
        const observer = new MutationObserver(() => { if (from !== undefined && dock.classList.contains("is-expanded") === ${done === "open"}) { observer.disconnect(); resolve(performance.now() - from); } });
        observer.observe(dock, { attributes: true });
        globalThis.__armed = true;
      })`) as Promise<number>;
      const opening = timed("open");
      await page.until("the clock runs", "globalThis.__armed");
      await page.move(icon);
      const opened = await opening;
      ok(opened >= 199 && opened < 300, `opened after ${opened} ms`);
      await page.until("it is wide", "document.querySelector('.dock-shell').getBoundingClientRect().width === 168");
      // Back within 0.3 s: it never closes.
      await page.move({ x: 5, y: 5 });
      await pause(120);
      await page.move(icon);
      await pause(400);
      same(await width(page), 168);
      const closing = timed("close");
      await pause(20);
      await page.move({ x: 5, y: 5 });
      const closed = await closing;
      ok(closed >= 299 && closed < 420, `closed after ${closed} ms`);
    }],
    ["only the drawn shell takes the mouse; the width it reserves does not", async (page) => {
      // Whether the app underneath gets the rest is the shell's to prove (P04-129, P05-019, P05-020).
      await open(page);
      const rail = await page.box(".dock");
      const shapes = (): Promise<Array<Rect & { radius: number }>> => page.evaluate("__picky.shell.hitShapes.rects");
      await page.until("the shell was told", "__picky.shell.hitShapes.rects.length === 1");
      same(await shapes(), [{ x: AREA.width - 40, y: rail.y, width: 36, height: rail.height, radius: 14 }]);
      same(await page.evaluate(`document.elementFromPoint(${rail.x + 10}, ${rail.y + 60})?.closest(".dock-shell") === null`), true);
      await hoverDock(page);
      await page.until("the whole width is claimed", "__picky.shell.hitShapes.rects[0]?.width === 168");
    }],
    ["a click opens a card, another click closes it, another row switches, and a press may leave the row", async (page) => {
      // parity: P04-048, P04-049, P04-050, P05-049, P05-050
      await open(page);
      await page.click(row("one"));
      await page.until("one opened", "document.querySelector('[data-card]')?.dataset.card === 'one'");
      await page.move({ x: 5, y: 5 });
      await pause(600);
      same(await page.evaluate("document.querySelectorAll('[data-card]').length"), 1);
      // Eight points away and off the row is still a click.
      const at = await page.centre(row("two"));
      const box = await page.box(row("two"));
      const edge = { x: at.x, y: box.y + 2 };
      await page.drag(edge, { x: edge.x, y: edge.y - 8 }, 2);
      await page.mouse("mouseReleased", { x: edge.x, y: edge.y - 8 });
      await page.until("two took its place", "document.querySelector('[data-card]')?.dataset.card === 'two'");
      await page.click(row("two"));
      await page.until("it closed", "document.querySelector('[data-card]') === null");
    }],
    ["resting on a row for 1 s offers to archive it, and the button is not the row", async (page) => {
      // parity: P04-041, P04-042
      await open(page);
      await hoverDock(page, row("three"));
      same(await page.evaluate("document.querySelector('.dock-archive') === null"), true);
      await pause(400);
      same(await page.evaluate("document.querySelector('.dock-archive') === null"), true);
      await page.until("the button came", `document.querySelector('${row("three")} .dock-archive')`);
      const button = await page.box(".dock-archive");
      same([button.width, button.height], [18, 18]);
      await page.click(".dock-archive");
      await pause(50);
      same(await sent(page, "session.archive"), [{ sessionId: "three" }]);
      same(await sent(page, "ui.openCard"), []);
      await page.move(await page.centre(row("one")));
      await page.until("it went with the pointer", "document.querySelector('.dock-archive') === null");
    }],
    ["names, dots, rings and marks say what each Pickle is doing", async (page) => {
      // parity: P04-024, P04-031, P04-032, P04-033, P04-036, P04-037, P04-046, P04-047
      await open(page);
      same(await page.evaluate(`document.querySelector('${row("one")}').title`), "결제 모듈 리팩터");
      const mark = (id: string): Promise<unknown> => page.evaluate(`(() => { const node = document.querySelector('${row(id)}'); return { dot: node.querySelector(".dock-dot")?.className.replace("dock-dot ", "") ?? null, ring: node.querySelector("[data-ring]")?.dataset.ring ?? null, face: node.querySelector("[data-face]").dataset.face, clock: node.querySelector("[data-mark=clock]") !== null, faded: getComputedStyle(node).opacity }; })()`);
      same(await mark("one"), { dot: "is-unread", ring: null, face: "completed", clock: false, faded: "1" });
      same(await mark("two"), { dot: null, ring: "todo", face: "running", clock: false, faded: "1" });
      same(await mark("three"), { dot: "is-attention is-blocked", ring: null, face: "blocked", clock: false, faded: "1" });
      same(await mark("four"), { dot: null, ring: null, face: "cancelled", clock: true, faded: "0.6" });
      same(await page.evaluate(`(() => { const button = document.querySelector('${row("one")} .dock-hit'); return [button.getAttribute("aria-label"), button.getAttribute("aria-description"), button.getAttribute("aria-pressed")]; })()`), ["Open or close 결제 모듈 리팩터", "Completed, Unread", "false"]);
    }],
    ["L rows add the status and the time; S names fade instead of ending in dots", async (page) => {
      // parity: P04-025, P04-026, P04-044, P04-027, P04-028, P04-061, P05-111
      await open(page);
      await page.evaluate("__picky.store.update({ preset: 'large', pinned: true })");
      await expanded(page);
      same(await text(page, `${row("three")} .dock-detail`), "Blocked · 7 months ago");
      same(await text(page, `${row("one")} .dock-detail`), "7 months ago");
      const color = (id: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector('${row(id)} .dock-title')).color`);
      ok((await text(page, `${row("four")} .dock-detail`))!.includes("30 min"), "the next send replaces the time");
      // Done and read steps back; unread, it does not.
      const unread = await color("one");
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, rows: { ...state.rows, one: { ...state.rows.one, unread: false } } }); })()");
      await page.until("it is read", `document.querySelector('${row("one")} .dock-dot') === null`);
      same([unread, await color("one")], ["rgb(26, 28, 27)", "rgb(51, 56, 54)"]);
      await page.evaluate("__picky.store.update({ preset: 'small' })");
      await expanded(page);
      const cut = (id: string): Promise<[boolean, string]> => page.evaluate(`(() => { const line = document.querySelector('${row(id)} .dock-title'); return [line.classList.contains("is-cut"), getComputedStyle(line).textOverflow]; })()`);
      same([await cut("three"), await cut("four")], [[true, "clip"], [false, "clip"]]);
      same(await page.evaluate(`document.querySelector('${group("group")} .dock-swatch') === null && document.querySelector('${group("group")} .dock-count') === null`), true);
    }],
    ["a header folds its group on this display only, and a double click is two clicks", async (page) => {
      // parity: P22-008, P04-060, P04-062, P04-063, P04-064, P04-065, P04-066, P04-076, P05-138, P05-139
      await open(page);
      same(await page.evaluate(`document.querySelector('${group("group")} [data-folder]').dataset.folder`), "outline");
      same(await text(page, `${group("group")} .dock-lane-label`), "제품 디자인 검토2");
      const card = (): Promise<string> => page.evaluate("getComputedStyle(document.querySelector('.dock-group-card')).backgroundColor");
      ok((await card()).includes("0.1"), `an open group is a card in its color: ${await card()}`);
      await page.click(group("group"));
      await page.until("it folded", `document.querySelector('${row("two")}') === null`);
      same(await page.evaluate(`(() => { const node = document.querySelector('${group("group")}'); return [node.querySelector("[data-folder]").dataset.folder, node.querySelector("[data-running]").dataset.running, node.querySelector(".dock-dot") !== null, node.querySelector(".dock-hit").getAttribute("aria-expanded")]; })()`), ["filled", "1", true, "false"]);
      same(await sent(page, "dock.setGroupCollapsed"), []);
      same(await page.evaluate("__picky.store.state.value.collapsed"), { group: true });
      // The open member shows on the header that hides it.
      await page.evaluate("__picky.source.set('ui', { selectedSessionId: null, armedTarget: null, notices: [], cardRequest: { action: 'open', sessionId: 'two', revision: 1 } })");
      await page.until("the header is selected", `document.querySelector('${group("group")}.is-selected')`);
      await page.click(group("group"));
      await page.until("it unfolded", `document.querySelector('${row("two")}')`);
    }],
    ["a row dragged past its neighbour floats, makes room, and is sent once on release, by neighbour", async (page) => {
      // parity: P04-084, P04-085, P04-086, P04-087, P05-127, P05-128, P05-129, P05-130
      await open(page);
      await hoverDock(page);
      const from = await page.centre(row("four"));
      const to = { x: from.x, y: (await page.box(row("one"))).y - 6 };
      await page.drag(from, to);
      await page.until("the others made room", `document.querySelector('.dock-list [data-entry]').dataset.entry === "session:four"`);
      const floating = await page.box(".dock-floating .dock-row");
      near(floating.y + floating.height / 2, to.y, 0.6, "the floating row follows the pointer");
      near(floating.width, 168 * 1.03, 0.1, "it is 3% larger");
      same(await sent(page, "dock.moveSession"), []);
      await page.mouse("mouseReleased", to);
      await pause(60);
      same(await sent(page, "dock.moveSession"), [{ sessionId: "four", placement: { kind: "before", anchorId: "one" } }]);
      same(await sent(page, "ui.openCard"), []);
    }],
    ["a dropped row stays while the Host answers, and a refusal puts it back without a word", async (page) => {
      // parity: P21-128, P22-014
      const order = (): Promise<string> => page.evaluate("[...document.querySelectorAll('.dock-list [data-entry]')].map((entry) => entry.dataset.entry).join(' ')");
      await open(page);
      await hoverDock(page);
      const before = await order();
      await page.evaluate("__picky.source.answer = (name) => (name === 'dock.moveSession' ? new Promise((resolve) => { window.answerMove = resolve; }) : undefined)");
      const from = await page.centre(row("four"));
      const to = { x: from.x, y: (await page.box(row("one"))).y - 6 };
      await page.drag(from, to);
      await page.mouse("mouseReleased", to);
      await page.until("the Host was asked", "window.answerMove !== undefined");
      await pause(400);
      ok((await order()).startsWith("session:four "), "it stays where it was dropped");
      await page.evaluate("window.answerMove({ ok: false, error: { code: 'unknownSession', message: 'no', uncertain: false } })");
      await page.until("it is back", `[...document.querySelectorAll('.dock-list [data-entry]')].map((entry) => entry.dataset.entry).join(' ') === ${JSON.stringify("ORDER")}`.replace("ORDER", before));
      same(await page.evaluate("document.querySelector('.hud-toast, .hud-dialog') === null"), true);
    }],
    ["dropping a row on a folded group joins it; back where it was sends nothing", async (page) => {
      // parity: P04-088, P04-089, P04-100, P05-131, P05-135
      await open(page);
      await page.click(group("group"));
      await hoverDock(page);
      const header = await page.centre(group("group"));
      const before = await page.box(".dock");
      await page.drag(await page.centre(row("one")), header);
      await page.until("the header is the target", `document.querySelector('${group("group")}.is-drop-target')`);
      same(await page.box(".dock"), before);
      await page.mouse("mouseReleased", header);
      await pause(60);
      same(await sent(page, "dock.moveSession"), [{ sessionId: "one", groupId: "group", placement: { kind: "before", anchorId: "two" } }]);
      const one = await page.centre(row("one"));
      await page.drag(one, { x: one.x, y: one.y + 40 });
      await page.mouse("mouseMoved", one, { buttons: 1 });
      await page.mouse("mouseReleased", one);
      await pause(60);
      same((await sent(page, "dock.moveSession")).length, 1);
    }],
    ["a header dragged below the last row moves its whole group", async (page) => {
      // parity: P04-093, P05-136
      await open(page);
      await hoverDock(page);
      const last = await page.centre(row("four"));
      await page.drag(await page.centre(group("group")), { x: last.x, y: last.y + 60 });
      const block = await page.box('[data-entry="group:group"]');
      ok(block.y > last.y - 40, "the block follows the pointer");
      await page.mouse("mouseReleased", { x: last.x, y: last.y + 60 });
      await pause(60);
      same(await sent(page, "dock.moveGroup"), [{ groupId: "group", placement: { kind: "end" } }]);
      same(await page.evaluate("__picky.store.state.value.collapsed"), {});
    }],
    ["a row pulled well away from the dock for half a second is archived; a group asks first", async (page) => {
      // parity: P04-095, P04-096, P04-073, P05-132, P05-137
      await open(page);
      await hoverDock(page);
      const from = await page.centre(row("four"));
      const away = { x: from.x - 130, y: from.y };
      await page.drag(from, away);
      same(await page.evaluate("document.querySelector('.dock-leave-badge') === null"), true);
      await page.until("it said Archive", "document.querySelector('.dock-leave-badge')?.textContent === 'Archive'");
      await page.mouse("mouseReleased", away);
      await pause(60);
      same(await sent(page, "session.archive"), [{ sessionId: "four" }]);
      const header = await page.centre(group("group"));
      await page.drag(header, { x: header.x - 130, y: header.y });
      await page.until("it said Remove", "document.querySelector('.dock-leave-badge')?.textContent === 'Remove'");
      await page.mouse("mouseReleased", { x: header.x - 130, y: header.y });
      await page.until("it asked", "document.querySelector('.hud-dialog')");
      same(await sent(page, "dock.removeGroup"), []);
      await page.key("Escape", { keyCode: 27 });
      await page.until("Esc keeps the group", "document.querySelector('.hud-dialog') === null");
      same(await sent(page, "dock.removeGroup"), []);
    }],
    ["another client changing the order ends the drag, and nothing is sent", async (page) => {
      // parity: P04-098, P05-134
      await open(page);
      await hoverDock(page);
      const from = await page.centre(row("four"));
      const to = { x: from.x, y: from.y - 60 };
      await page.drag(from, to);
      await page.until("it floats", "document.querySelector('.dock-floating')");
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, entries: [...state.entries].reverse() }); })()");
      await page.until("the drag ended", "document.querySelector('.dock-floating') === null");
      await page.mouse("mouseReleased", to);
      await pause(60);
      same([await sent(page, "dock.moveSession"), await sent(page, "ui.openCard")], [[], []]);
    }],
    ["holding a row near the end of a long list scrolls it", async (page) => {
      // parity: P04-097, P05-133
      await open(page, "crowded", { width: 1000, height: 640 });
      await hoverDock(page);
      const list = await page.box(".dock-list");
      const end = { x: list.x + 80, y: list.y + list.height - 6 };
      await page.drag(await page.centre(row("p2")), end);
      await page.until("it scrolled several rows", "document.querySelector('.dock-list').scrollTop > 120");
      await page.mouse("mouseReleased", end);
      await pause(200);
      const stopped = await page.evaluate("document.querySelector('.dock-list').scrollTop");
      await pause(300);
      same(await page.evaluate("document.querySelector('.dock-list').scrollTop"), stopped);
      const [move] = await sent(page, "dock.moveSession") as Array<{ sessionId: string; placement: { anchorId: string } }>;
      ok(move!.sessionId === "p2" && Number(move!.placement.anchorId.slice(1)) > 12, JSON.stringify(move));
    }],
    ["the row menu holds the dock open and offers what this Pickle can do", async (page) => {
      // parity: P04-055, P04-056, P04-057, P05-103, P05-104, P05-146
      await open(page);
      await hoverDock(page);
      await page.click(row("two"), { button: "right" });
      await page.until("the menu opened", "document.querySelector('.hud-menu')");
      same(await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].map((item) => [item.textContent, item.disabled])"), [
        ["Pin Input to This Pickle", false], ["Send Next Input to This Pickle", false], ["Compact", true], ["Remove from Group", false], ["Archive", false], ["Stop", false],
      ]);
      const focused = "[...document.querySelectorAll('.hud-menu-item')].indexOf(document.activeElement)";
      await page.until("it has the keyboard", `${focused} === 0`);
      await page.key("ArrowDown", { keyCode: 40 });
      same(await page.evaluate(focused), 1);
      await page.move({ x: 400, y: 700 });
      await pause(500);
      same(await width(page), 168);
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((item) => item.textContent === 'Remove from Group').click()");
      same(await sent(page, "dock.moveSession"), [{ sessionId: "two", placement: { kind: "after", anchorId: "group" } }]);
      await page.until("the dock closed", "document.querySelector('.dock-shell').getBoundingClientRect().width === 36");
      await page.click(row("one"), { button: "right" });
      await page.until("the menu opened", "document.querySelector('.hud-submenu')");
      await page.move(await page.centre(".hud-submenu"));
      await page.until("the groups opened", "document.querySelector('.hud-submenu .hud-menu-item + .hud-menu')");
      await page.click(".hud-submenu .hud-menu .hud-menu-item");
      await pause(50);
      same((await sent(page, "dock.moveSession"))[1], { sessionId: "one", groupId: "group", placement: { kind: "end" } });
    }],
    ["an empty group keeps a row's place that says what it takes, and starts a Pickle there", async (page) => {
      // parity: P04-074, P05-143
      await open(page);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); const { two, three, ...rows } = state.rows; source.set('dock', { ...state, rows, entries: state.entries.map((entry) => entry.kind === 'group' ? { ...entry, group: { ...entry.group, memberIds: [] } } : entry) }); })()");
      await hoverDock(page);
      same([await text(page, ".dock-empty .dock-title"), (await page.box(".dock-empty")).height], ["Drop a Pickle", 28]);
      await page.move(await page.centre(".dock-empty"));
      await page.until("pointed at", "document.querySelector('.dock-empty .dock-title').textContent === 'Start Pickle'");
      // As on the Mac, the header is what takes a row, and the place becomes its gap.
      const [from, slot] = [await page.centre(row("four")), await page.centre(group("group"))];
      await page.drag(from, slot);
      await page.until("it would take the row", `document.querySelector('.dock-entry.is-targeted .dock-members ${row("four")}.is-placeholder')`);
      await page.mouse("mouseReleased", slot);
      await pause(50);
      same(await sent(page, "dock.moveSession"), [{ sessionId: "four", groupId: "group", placement: { kind: "end" } }]);
      await page.until("the dock came to rest", "document.querySelector('.dock-empty') && document.getAnimations().every((animation) => animation.playState !== 'running')");
      await page.click(".dock-empty");
      await page.until("the popover opened", "document.querySelector('.hud-popover')");
    }],
    ["a group's menu renames and colors it", async (page) => {
      // parity: P04-071, P04-072, P05-140, P05-144, P22-005
      await open(page);
      await hoverDock(page);
      await page.click(`${group("group")} .dock-swatch`);
      await page.until("the colors opened", "document.querySelectorAll('.hud-menu-item').length === 7");
      same(await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].map((item) => [item.textContent, item.getAttribute('aria-checked')])"), [["Gray", "true"], ["Amber", "false"], ["Teal", "false"], ["Blue", "false"], ["Purple", "false"], ["Pink", "false"], ["Red", "false"]]);
      await page.evaluate("document.querySelectorAll('.hud-menu-item')[3].click()");
      same(await sent(page, "dock.setGroupColor"), [{ groupId: "group", colorRaw: 2 }]);
      await page.click(group("group"), { button: "right" });
      await page.until("its menu opened", "document.querySelector('.hud-menu')");
      await page.evaluate("[...document.querySelectorAll('.hud-menu-item')].find((item) => item.textContent.startsWith('Rename')).click()");
      await page.until("the field has the keyboard", "document.activeElement?.matches('.hud-field')");
      await page.type("  Release  ");
      await page.key("Enter", { keyCode: 13 });
      await pause(50);
      same(await sent(page, "dock.renameGroup"), [{ groupId: "group", name: "Release" }]);
    }],
    ["the New popover lists each folder once and starts a Pickle in the group it was opened from", async (page) => {
      // parity: P04-068, P04-069, P05-149, P05-150, P05-151, P05-159
      await open(page);
      await hoverDock(page, group("group"));
      await page.click(`${group("group")} .dock-mini-button`);
      await page.until("it opened", "document.querySelector('.hud-popover')");
      same((await page.box(".hud-popover")).width, 286);
      same(await page.evaluate("[...document.querySelectorAll('.hud-popover .hud-folder')].map((row) => row.title)"), ["/Users/me/shop", "/Users/me/site", "/Users/me/notes", "/tmp/x"]);
      await page.evaluate("document.querySelectorAll('.hud-popover .hud-folder')[2].querySelectorAll('button')[1].click()");
      same(await sent(page, "folders.pin"), [{ cwd: "/Users/me/notes" }]);
      ok(await page.evaluate("document.querySelector('.hud-popover') !== null"), "pinning keeps it open");
      await page.evaluate("document.querySelectorAll('.hud-folder-start')[2].click()");
      await page.until("it closed", "document.querySelector('.hud-popover') === null");
      const [created] = await sent(page, "pickle.create") as Array<{ sessionId: string }>;
      ok(/^session-[0-9a-f-]{36}$/.test(created!.sessionId), "the page names the Pickle, to know it when it comes");
      same(created, { sessionId: created!.sessionId, cwd: "/Users/me/notes", dockGroupId: "group" });
      await page.click(".dock-utilities .is-new");
      await page.until("again, for no group", "document.querySelector('.hud-popover')");
      await page.click({ x: 200, y: 700 });
      await page.until("a press outside closes it", "document.querySelector('.hud-popover') === null");
    }],
    ["the ribbon keeps the dock open and the tab changes its size in steps", async (page) => {
      // parity: P04-009, P04-123, P04-124, P05-105, P05-106, P05-107
      await open(page);
      await hoverDock(page);
      await page.click(".dock-ribbon");
      await page.move({ x: 5, y: 5 });
      await pause(500);
      same([await width(page), await page.evaluate("document.querySelector('.dock-ribbon').getAttribute('aria-pressed')")], [168, "true"]);
      same(await page.evaluate("document.querySelector('.dock-resize-tab').classList.contains('is-visible')"), false);
      await hoverDock(page);
      const tab = await page.centre(".dock-resize-tab");
      same(await page.box(".dock-resize-tab"), { ...(await page.box(".dock-resize-tab")), x: AREA.width - 4 - 168 - 7.5, width: 8, height: 32 });
      await page.drag(tab, { x: tab.x - 42, y: tab.y });
      await page.until("L", "document.querySelector('.dock.size-large')");
      await page.mouse("mouseMoved", { x: tab.x + 42, y: tab.y }, { buttons: 1 });
      await page.until("S", "document.querySelector('.dock.size-small')");
      await page.mouse("mouseReleased", { x: tab.x + 42, y: tab.y });
      same(await page.evaluate("__picky.store.state.value.preset"), "small");
    }],
    ["the notch puts the dock away as one button with the unread count, and a click brings it back", async (page) => {
      // parity: P04-006, P04-126, P04-127, P04-128, P05-116, P05-117
      await open(page);
      const rail = await page.box(".dock");
      await page.click(".dock-notch");
      await page.until("it is a button", "document.querySelector('.dock-minimized')");
      const button = await page.box(".dock-minimized");
      same(button, { x: rail.x + rail.width - 18 - 16, y: rail.y - 8, width: 32, height: 32 });
      same(await text(page, ".dock-minimized-count"), "1");
      await page.until("only the button takes the mouse", "__picky.shell.hitShapes.rects.length === 1 && __picky.shell.hitShapes.rects[0].width === 32");
      const at = { x: button.x + 16, y: button.y + 16 };
      await page.drag(at, { x: at.x, y: at.y + 60 });
      await page.mouse("mouseReleased", { x: at.x, y: at.y + 60 });
      await pause(50);
      ok(await page.evaluate("document.querySelector('.dock-minimized') !== null"), "a move does not restore it");
      await page.click(".dock-minimized");
      await page.until("the dock is back, lower", `document.querySelector('.dock')?.getBoundingClientRect().y > ${rail.y + 40}`);
    }],
    ["double-clicking the handle lays the dock along the bottom edge, where cells hover into the name row", async (page) => {
      // parity: P04-019, P04-107, P04-108, P04-110, P04-121, P05-092, P05-113, P05-114
      await open(page);
      await page.evaluate("__picky.store.update({ position: { side: 'right', anchorPercent: 60 } })");
      const handle = await page.centre(".dock-handle");
      await page.click(handle);
      await page.mouse("mousePressed", handle, { clickCount: 2 });
      await page.mouse("mouseReleased", handle, { clickCount: 2 });
      await page.until("it is horizontal", "document.querySelector('.dock.side-bottom')");
      const rail = await page.box(".dock");
      same(rail.y + rail.height, AREA.height - 4);
      same((await page.box(".dock-shell")).height, 36);
      const name = async (selector: string): Promise<string> => {
        await page.move(await page.centre(selector));
        await expanded(page);
        await pause(40);
        return (await text(page, ".dock-name-row"))!;
      };
      same(await name(row("one")), "결제 모듈 리팩터Completed");
      same(await name(group("group")), "제품 디자인 검토2");
      same(await name("[data-add-slot]"), 'Start a Pickle in "제품 디자인 검토"');
      same(await name(".dock-utilities .is-new"), "New");
      same(await name(".dock-utilities .is-archive"), "Archived Pickles");
      // On the way into the name row the last cell keeps it.
      await name(row("four"));
      await page.move(await page.centre(".dock-name-title"));
      await pause(400);
      same(await text(page, ".dock-name-title"), "Old idea");
      await page.click(".dock-name-button");
      await pause(50);
      same(await sent(page, "session.archive"), [{ sessionId: "four" }]);
    }],
    ["nothing is drawn before the Host listed its Pickles, and then an empty dock offers a new one", async (page) => {
      // parity: P04-114, P05-016, P21-096
      await open(page, "loading");
      same(await page.evaluate("document.querySelector('.dock') === null"), true);
      await open(page, "empty");
      await page.click('.dock-list [data-target="newPickle"]');
      await page.until("the popover opened", "document.querySelector('.hud-popover')");
    }],
    ["a Pickle that completes while the page watches flashes twice; one that was already done does not", async (page) => {
      // parity: P04-045, P05-148, P21-192
      await open(page);
      const flashes = (id: string): Promise<number> => page.evaluate(`document.querySelector('${row(id)} .dock-row-flash').getAnimations().length`);
      same(await flashes("one"), 0);
      await page.evaluate("(() => { const { source } = __picky; let state; source.subscribe('dock', (next) => { state = next; })(); source.set('dock', { ...state, rows: { ...state.rows, two: { ...state.rows.two, status: 'completed' } } }); })()");
      await page.until("it flashes", `document.querySelector('${row("two")} .dock-row-flash').getAnimations().length === 1`);
      same(await page.evaluate(`document.querySelector('${row("two")} .dock-row-flash').getAnimations()[0].effect.getComputedTiming().iterations`), 2);
      same(await flashes("one"), 0);
      await page.until("it ended", `document.querySelector('${row("two")} .dock-row-flash').getAnimations().length === 0`);
    }],
  ]);
} finally {
  await site.close();
}
