#!/usr/bin/env tsx
/** The pull request chip and the small parts of its popover, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/pull-parts-check.ts [name part ...]`. */
import { github, pullRequest } from "../src/testing/panels";
import { has, open, pause, press, sent, site, text } from "./card-kit";
import { boxes, boxOf, colorOf, draws, one, scale, styleOf, token } from "./bubble-kit";
import { ok, runChecks, same, type Page } from "./checks";
import { lightens } from "./pixels";

type More = NonNullable<Parameters<typeof pullRequest>[0]>;
const show = (page: Page, more: More, session: object = {}): Promise<void> => page.evaluate(`__picky.source.set("github", ${JSON.stringify(github(pullRequest(more), session))})`);
const start = (page: Page): Promise<void> => open(page, {}, { recording: "panels" });
/** What stands on the chip, by the part it draws. */
const parts = (page: Page): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.gh-chip [data-part]')].map((node) => [node.dataset.part, node.innerText.trim()].filter(Boolean).join(' '))");
const part = (name: string): string => `document.querySelector('.gh-chip [data-part="${name}"]')`;
const reviewer = (login: string, verdict: "approved" | "changesRequested" | "commented"): More["reviewers"] => [{ login, verdict, reviewedBeforeHead: false, isBot: false }];
const quiet = { reviewDecision: "none", reviewers: [], requestedReviewers: [], threads: { unresolved: 0, total: 0 }, ci: { state: "none", total: 0, passed: 0, failing: 0, running: 0 }, activity: null } as const satisfies More;
const ci = (state: "passing" | "failing" | "running"): More["ci"] => ({ state, total: 3, passed: 1, failing: 1, running: 1 });
const popover = async (page: Page): Promise<void> => { await page.click(".cx-pull"); await page.until("the popover", has(".gh-popover")); };
const noteField = async (page: Page): Promise<void> => { await popover(page); await press(page, ".gh-settings"); await page.until("the note", has(".gh-note-field input")); await toNote(page); };
/** The keyboard in the note, once the popover has found its place. */
const toNote = async (page: Page): Promise<void> => {
  await page.until("it has the keyboard", "(() => { const input = document.querySelector('.gh-note-field input'); if (document.activeElement === input) return true; input.focus(); return false; })()");
  await page.evaluate("(() => { const input = document.activeElement; input.setSelectionRange(input.value.length, input.value.length); })()");
};
const notes = async (page: Page): Promise<unknown[]> => (await sent(page, "github.setAutoManage") as Array<{ note?: string }>).map(({ note }) => note);
const saved = (page: Page, note: string): Promise<void> => page.until(`"${note}" is saved`, `__picky.source.sent.filter(({ name }) => name === 'github.setAutoManage').at(-1)?.args.note === ${JSON.stringify(note)}`);

try {
  await runChecks("pull-parts", [
    ["the chip is a capsule in the color of the pull request's state", async (page) => {
      await start(page);
      // parity: P01-214
      const chip = one(".gh-chip");
      for (const [more, state] of [[{}, "open"], [{ isDraft: true }, "draft"], [{ state: "merged" }, "merged"], [{ state: "closed" }, "closed"]] as Array<[More, string]>) {
        await show(page, { ...quiet, number: 812, ...more });
        const color = await colorOf(page, `var(--ds-integration-git-hub-pr-${state})`);
        await page.until(state, `getComputedStyle(${chip}).color === ${JSON.stringify(color)}`);
        const tint = (share: number): Promise<string> => colorOf(page, `color-mix(in srgb, var(--ds-integration-git-hub-pr-${state}) ${share}%, transparent)`);
        same(await styleOf(page, chip, "background-color", "box-shadow", "padding"), [await tint(5), `${await tint(32)} 0px 0px 0px 0.5px inset`, "2px 5px"]);
        await page.evaluate("(() => { document.documentElement.dataset.theme = 'dark'; })()");
        same(await styleOf(page, chip, "background-color"), [await tint(10)]);
        await page.evaluate("(() => { document.documentElement.dataset.theme = 'light'; })()");
      }
      const [box, mark, number] = [await boxOf(page, chip), await boxOf(page, `${chip}.firstElementChild`), await boxOf(page, one(".gh-chip-number"))];
      same([mark.width, mark.height, await page.evaluate("document.querySelector('.gh-chip-number').innerText")], [11, 11, "#812"]);
      ok(mark.right <= number.x && parseFloat((await styleOf(page, chip, "border-radius"))[0]!) >= box.height / 2, "the mark, then the number, in a capsule");
    }],
    ["a draft, a merged and a closed one say so after the number", async (page) => {
      await start(page);
      // parity: P01-215
      for (const [more, words] of [[{}, "#482"], [{ isDraft: true }, "#482 Draft"], [{ state: "merged" }, "#482 Merged"], [{ state: "closed" }, "#482 Closed"]] as Array<[More, string]>) {
        await show(page, { ...quiet, ...more });
        await page.until(words, `document.querySelector('.gh-chip').innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words)}`);
      }
      const [number, word] = [await boxOf(page, one(".gh-chip-number")), await boxOf(page, one(".gh-chip-word"))];
      ok(number.right <= word.x, "after it");
    }],
    ["the chip shows what the reviews say, and nothing while they are only awaited", async (page) => {
      await start(page);
      const shows = async (more: More, expected: string[]): Promise<void> => {
        await show(page, { ...quiet, ...more });
        await page.until(expected.join() || "nothing", `[...document.querySelectorAll('.gh-chip [data-part]')].map((node) => [node.dataset.part, node.innerText.trim()].filter(Boolean).join(' ')).join() === ${JSON.stringify(expected.join())}`);
      };
      // parity: P01-216
      for (const isDraft of [false, true]) {
        await shows({ isDraft, reviewers: reviewer("kim", "approved") }, ["approved"]);
        same([await draws(page, part("approved"), "checkmark.circle.fill"), await styleOf(page, part("approved"), "color")], [true, [await token(page, "success-text")]]);
        await shows({ isDraft, reviewers: reviewer("kim", "changesRequested") }, ["changesRequested"]);
        same([await draws(page, part("changesRequested"), "arrow.uturn.backward.circle.fill"), await styleOf(page, part("changesRequested"), "color")], [true, [await token(page, "warning-text")]]);
        await shows({ isDraft, requestedReviewers: ["kim"] }, []);
      }
      await shows({ state: "merged", reviewers: reviewer("kim", "approved") }, []);
      // parity: P01-217
      await shows({ reviewers: reviewer("kim", "approved"), requestedReviewers: ["park"] }, ["approvals 1/2"]);
      same([await draws(page, part("approvals"), "checkmark.circle"), await styleOf(page, part("approvals"), "color")], [true, [await token(page, "text-secondary")]]);
      await shows({ reviewers: [...reviewer("kim", "approved")!, ...reviewer("park", "approved")!] }, ["approved"]);
      // parity: P01-218
      await shows({ threads: { unresolved: 5, total: 9 } }, ["threads 5"]);
      ok(await draws(page, part("threads"), "text.bubble"), "a speech bubble");
      await shows({ threads: { unresolved: 0, total: 9 } }, []);
      // parity: P01-219
      for (const [state, symbol, color] of [["passing", "checkmark", "success-text"], ["failing", "xmark", "destructive-text"], ["running", "circle.dotted", "info"]] as const) {
        await shows({ ci: ci(state) }, [state]);
        same([await draws(page, part(state), symbol), await styleOf(page, part(state), "color")], [true, [await token(page, color)]]);
      }
      await shows({ ci: ci("passing"), reviewers: reviewer("kim", "approved") }, ["approved"]);
      await shows({ ci: ci("running"), reviewers: reviewer("kim", "approved") }, ["approved", "running"]);
    }],
    ["news that nobody saw yet is a dot on the chip's corner", async (page) => {
      await start(page);
      // parity: P01-220
      const [chip, dot] = [await boxOf(page, one(".gh-chip")), await boxOf(page, one(".gh-chip-dot"))];
      same([dot.width, dot.height, dot.right - chip.right, chip.y - dot.y], [6, 6, 2, 2]);
      same(await styleOf(page, one(".gh-chip-dot"), "background-color", "box-shadow", "border-radius"), [await token(page, "accent"), `${await token(page, "surface1")} 0px 0px 0px 1.5px`, "50%"]);
      await show(page, {}, { unread: false });
      await page.until("seen", "document.querySelector('.gh-chip-dot') === null");
    }],
    ["the rows that are on their way have places that pulse", async (page) => {
      await start(page);
      await show(page, {}, { detail: undefined });
      await popover(page);
      // parity: P01-221
      await page.until("the places", "document.querySelectorAll('.gh-placeholders').length === 2");
      same(await page.evaluate("[...document.querySelectorAll('.gh-placeholders')].map((list) => [...list.children].map((row) => row.querySelectorAll('b').length))"), [[2, 2, 2], [1, 1, 1]]);
      same(await page.evaluate("[...document.querySelectorAll('.gh-placeholders')].map((node) => node.getAttribute('aria-label'))"), ["Loading", "Loading"]);
      same(await page.evaluate("(() => { const [run] = document.querySelector('.gh-placeholders').getAnimations(); const { duration, iterations } = run.effect.getTiming(); return [duration, iterations === Infinity, run.effect.getKeyframes().map(({ offset, opacity }) => [offset, opacity])]; })()"), [1_600, true, [[0, "1"], [0.5, "0.5"], [1, "1"]]]);
      same([...await styleOf(page, one(".gh-placeholders b"), "height", "background-color"), ...await styleOf(page, one(".gh-placeholders i"), "width", "height")], ["10px", await token(page, "surface3"), "12px", "12px"]);
    }],
    ["a note is saved with Return, on leaving it, when typing stops and when the popover closes, and only when it changed", async (page) => {
      await start(page);
      await noteField(page);
      // parity: P01-222
      // Each of the three before typing has stopped for long enough: the clock of the page stands still.
      await page.evaluate("(() => { globalThis.__timers = []; globalThis.__set = setTimeout; globalThis.setTimeout = (run, ms, ...rest) => (ms === 700 ? (__timers.push(run), 0) : __set(run, ms, ...rest)); })()");
      await page.type("  run e2e ");
      same(await notes(page), []);
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await saved(page, "run e2e");
      await page.type("too");
      await page.evaluate("document.activeElement.blur()");
      await saved(page, "run e2e too");
      await toNote(page);
      await page.type(" !");
      await page.key("Escape", { keyCode: 27 });
      await page.until("closed", "document.querySelector('.gh-popover') === null");
      same(await notes(page), ["run e2e", "run e2e too", "run e2e too !"]);
      // Typing that stops: after 0.7 s, and not before.
      await page.evaluate("(() => { globalThis.setTimeout = __set; })()");
      await show(page, { note: "kept" });
      await noteField(page);
      await page.evaluate("(() => { const input = document.querySelector('.gh-note-field input'); input.addEventListener('input', () => { globalThis.__typed = performance.now(); }); const { command } = __picky.source; __picky.source.command = (name, args) => { if (name === 'github.setAutoManage') globalThis.__saved = performance.now(); return command.call(__picky.source, name, args); }; })()");
      await page.type(" on");
      await page.until("saved by itself", "globalThis.__saved");
      const waited = await page.evaluate("globalThis.__saved - globalThis.__typed") as number;
      ok(waited >= 695 && waited < 1_600, `after ${waited} ms`);
      // What is the same but for the spaces around it is not sent.
      const before = await notes(page);
      const now = await page.evaluate("document.querySelector('.gh-note-field input').value") as string;
      await page.evaluate("document.querySelector('.gh-note-field input').select()");
      await page.type(` ${now} `);
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await pause(1_000);
      same(await notes(page), before);
    }],
    ["a note ends at 500, and never in the middle of an emoji", async (page) => {
      await start(page);
      await noteField(page);
      // parity: P01-223
      const value = async (typed: string): Promise<string> => {
        await page.evaluate("document.querySelector('.gh-note-field input').focus(), document.querySelector('.gh-note-field input').select()");
        await page.type(typed);
        return page.evaluate("document.querySelector('.gh-note-field input').value");
      };
      same(await value("x".repeat(500)), "x".repeat(500));
      same(await value("y".repeat(501)), "y".repeat(500));
      same(await value(`${"z".repeat(499)}\u{1f600}`), "z".repeat(499));
      same(await value(`${"w".repeat(498)}\u{1f600}`), `${"w".repeat(498)}\u{1f600}`);
    }],
    ["the Host's note replaces the one on the screen, but not what the user is writing", async (page) => {
      await start(page);
      await show(page, { note: "first" });
      await noteField(page);
      // parity: P01-224
      const value = "document.querySelector('.gh-note-field input').value";
      same(await page.evaluate(value), "first");
      await show(page, { note: "second" });
      await page.until("the Host's", `${value} === 'second'`);
      await page.evaluate("(() => { const set = setTimeout; globalThis.setTimeout = (run, ms, ...rest) => (ms === 700 ? 0 : set(run, ms, ...rest)); })()");
      await page.evaluate("document.querySelector('.gh-note-field input').focus(), document.querySelector('.gh-note-field input').select()");
      await page.type("mine");
      await show(page, { note: "third", title: "Another title" });
      await page.until("the Host's news is here", "document.querySelector('.gh-name').textContent === 'Another title'");
      same(await page.evaluate(value), "mine");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      same((await notes(page)).at(-1), "mine");
    }],
    ["buttons that do not fit beside each other stand one under the other, on the right", async (page) => {
      await start(page);
      await show(page, { mergeStateStatus: "CLEAN", activity: null });
      await popover(page);
      await press(page, ".gh-status .gh-split-main");
      await page.until("the question", has(".gh-question .gh-buttons"));
      // parity: P01-225
      const [row] = await boxes(page, ".gh-question .gh-buttons");
      const beside = await boxes(page, ".gh-question .gh-buttons > *");
      same([beside.length, beside[0]!.y, beside[1]!.x, beside[1]!.right], [2, beside[1]!.y, beside[0]!.right + 8, row!.right]);
      await page.evaluate("(() => { document.querySelector('.gh-question .gh-buttons .is-primary').textContent = 'Merge it with a label of many more words'; })()");
      await scale(page, 1.3);
      const stacked = await boxes(page, ".gh-question .gh-buttons > *");
      ok(stacked[1]!.y === stacked[0]!.bottom + 8, "one under the other");
      same([stacked[0]!.right, stacked[1]!.right], Array(2).fill((await boxOf(page, one(".gh-question .gh-buttons"))).right));
    }],
    ["the main part of a split button dims while it is held, when it can be pressed", async (page) => {
      await start(page);
      await show(page, { mergeStateStatus: "CLEAN", activity: null });
      await popover(page);
      // parity: P01-227
      const main = one(".gh-status .gh-split-main");
      const { x, y, width, height } = await boxOf(page, main);
      const middle = { x: x + width / 2, y: y + height / 2 };
      const held = async (): Promise<string[]> => {
        await page.move(middle);
        await page.mouse("mousePressed", middle, { buttons: 1 });
        const now = [...await styleOf(page, main, "opacity"), ...await styleOf(page, one(".gh-status .gh-split-menu"), "opacity")];
        await page.mouse("mouseReleased", { x: 5, y: 5 });
        return now;
      };
      same(await styleOf(page, main, "opacity"), ["1"]);
      same(await held(), ["0.7", "1"]);
      if (!(await page.evaluate("document.querySelector('.gh-popover') !== null"))) await popover(page);
      await page.evaluate(`(() => { ${main}.disabled = true; })()`);
      same(await held(), ["1", "1"]);
    }],
    ["what can be pressed on the card, its popovers and in the dock gets lighter under the pointer", async (page) => {
      await start(page);
      await page.until("the list of what waits", has(".sm-panel"));
      // Closed, or the shadow of its list lies on it.
      await press(page, ".sm-line");
      await page.until("closed", "document.querySelector('.sm-panel') === null");
      await lightens(page, one(".sm-line"));
      await press(page, ".sm-line");
      await page.until("open", has(".sm-panel"));
      const row = await boxOf(page, one('[data-scheduled="d1"]'));
      await page.move({ x: row.x + 10, y: row.y + 10 });
      await page.until("its buttons", `getComputedStyle(${one('[data-scheduled="d1"] .sm-tools')}).opacity === '1'`);
      await lightens(page, one('[data-scheduled="d1"] .sm-tools button'), { from: { x: row.x + 10, y: row.y + 10 } });
      await show(page, { mergeStateStatus: "CLEAN", activity: null });
      await popover(page);
      await lightens(page, one(".gh-status .gh-split"), { hasFill: true });
      // The Mac's menus have no light of their own.
      for (const menu of [".gh-more", ".gh-style"]) {
        const { x, y, width, height } = await boxOf(page, one(menu));
        await page.move({ x: x + width / 2, y: y + height / 2 });
        await page.until("the pointer is on it", `${one(menu)}.matches('[data-hover]')`);
        same(await styleOf(page, one(menu), "filter"), ["none"]);
      }
      await page.open(`${site.origin}/?lang=en&theme=light&recording=notices`);
      await page.evaluate("__picky.store.update({ pinned: true })");
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the dock is open", has(".dock.is-expanded"));
      await page.evaluate("for (const node of document.querySelectorAll('[data-corner]')) node.remove()");
      const alarm = await page.centre('[data-notice="alarm"]');
      await page.move(alarm);
      await page.until("its buttons", has(".dock-alarm-buttons button"));
      const bell = await boxOf(page, one('[data-notice="alarm"] .dock-lane-icon'));
      await lightens(page, one(".dock-alarm-buttons button"), { hasFill: true, from: { x: bell.x + bell.width / 2, y: bell.y + bell.height / 2 } });
    }],
    ["Edit beside a style leads to that style's editor in the Hub", async (page) => {
      // parity: P01-228, P02-066
      await start(page);
      await popover(page);
      await press(page, ".gh-settings");
      await page.until("the style", has(".gh-preview .gh-link"));
      await press(page, ".gh-preview .gh-link");
      await page.until("the popover closed", "document.querySelector('.gh-popover') === null");
      const [{ window }] = await sent(page, "shell.openWindow") as [{ window: object }];
      // The Hub gets from the shell what the card asked for, before it knows any style.
      const { styles } = github();
      await page.open(`${site.origin}/hub.html?recording`);
      await page.evaluate(`__hub.openHub(__hub.host, ${JSON.stringify(window)})`);
      const topics = { connection: { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } }, githubConnector: { connector: { revision: 1, state: "connected", watching: true, login: "me" } }, github: { sessions: {}, styles: styles.map((style) => ({ edited: false, ...style })) } };
      for (const [topic, state] of Object.entries(topics)) await page.evaluate(`__hub.source.set(${JSON.stringify(topic)}, ${JSON.stringify(state)})`);
      await page.until("the editor", "document.querySelector('.hb-dialog')");
      const chosen = styles.find(({ id }) => id === "ask")!;
      const fields = await page.evaluate("[...document.querySelectorAll('.hb-dialog :is(input:not([type]), input[type=text], textarea)')].map((node) => node.value)") as string[];
      ok(fields.includes(chosen.instruction), JSON.stringify(fields));
    }],
  ]);
} finally {
  await site.close();
}
