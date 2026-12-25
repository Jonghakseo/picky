#!/usr/bin/env tsx
/** The bubbles of requests and replies, and what shows beside them, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/bubbles-check.ts [name part ...]`. */
import { answers, agent, change, compose, has, items, lines, open, press, sent, site, system, TALL, text, time, user, type Item, PICTURES } from "./card-kit";
import { boxes, boxOf, card, choose, closeMenu, colorOf, copied, draws, menuOn, noMenuOn, one, scale, styleOf, token, unfolding, wear } from "./bubble-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

const WORDS = "word ".repeat(160);
const LONG = "A reply that is long enough to be read as a report. ".repeat(4);
const fence = (count: number): string => `\`\`\`\n${lines(count)}\n\`\`\``;
const REPORT = ".by-button.is-report";
const command = (words: string, status: "submitted" | "failed" = "submitted"): Item => ({ kind: "command_receipt", text: words, commandReceipt: { command: words, status } });
const skill = '<skill name="release" location="/skills/r/SKILL.md">\nThe body\n</skill>\n\nPrepare **it**';
const frames = (page: Page): Promise<unknown> => page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
const shown = (node: string): string => `getComputedStyle(${node}).opacity === '1'`;
const hidden = (node: string): string => `getComputedStyle(${node}).opacity === '0'`;
const over = async (page: Page, node: string): Promise<void> => { const { x, y } = await boxOf(page, node); await page.move({ x: x + 8, y: y + 8 }); };

try {
  await runChecks("bubbles", [
    ["a request and a reply have the Mac's widest widths on a narrow, the usual and a wide card", async (page) => {
      await open(page, items(user("Ok"), user(WORDS), agent("Ok"), agent(WORDS)), TALL);
      const widths = async (width: number): Promise<{ user: number; agent: number; free: number; right: number; left: number }> => {
        await card(page, width);
        await page.until("the card is that wide", `document.querySelector('[data-card]').offsetWidth === ${width}`);
        const [frame, request, reply] = [await boxOf(page, one("[data-card]")), await boxOf(page, one(".bubble--user", 1)), await boxOf(page, one(".bubble--agent", 1))];
        return { user: request.width, agent: reply.width, free: request.x - frame.x - 12, right: frame.right - request.right, left: reply.x - frame.x };
      };
      const [usual, narrow, wide] = [await widths(446), await widths(360), await widths(1_000)];
      // parity: P01-002, P01-023
      // The column is the card less 24. Its 96%, itself less 16, and 720, in steps of 8; the time beside it takes 60 of that.
      same([usual.user, narrow.user, wide.user], [400 - 60, 320 - 60, 720 - 60]);
      ok([usual, narrow, wide].every(({ free }) => free >= 16), "at least 16 free on the left");
      same([usual.right, narrow.right, wide.right], [12, 12, 12]);
      // parity: P01-003
      same([usual.agent, narrow.agent, wide.agent], [416 - 60, 336 - 60, 720 - 60]);
      same([usual.left, narrow.left, wide.left], [12, 12, 12]);
      const [frame, composer] = [await boxOf(page, one("[data-card]")), await boxOf(page, one(".composer"))];
      same([composer.x - frame.x, frame.right - composer.right], [12, 12]);
      // parity: P01-005
      const short = await boxOf(page, one(".bubble--user"));
      const words = await page.evaluate("(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('.bubble--user p')); return range.getBoundingClientRect().width; })()") as number;
      near(short.width, words + 20, 0.5, "a short one hugs its words");
      ok((await boxOf(page, one(".bubble--user", 1))).height > 60, "a long one wraps");
    }],
    ["the bars above the composer keep 12 from the card's edges, as the composer does", async (page) => {
      // parity: P01-003
      const at = new Date(Date.now() - 65_000).toISOString();
      const task = { sessionId: "one", piSessionId: "p", runtimeInstanceId: "r", providerId: "pi.async-tasks", providerInstanceId: "i", taskId: "t", rootTaskId: "t", kind: "bash", title: "Reindex", execution: "running", presence: "active", registration: "spawned", providerRevision: 1, controlGeneration: 1, createdAt: at, updatedAt: at, details: { startedAt: at } };
      const work = { tracking: "ready", activeRootCount: 1, pendingCompletionCount: 0, uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: false };
      const measure = async (bars: string[]): Promise<void> => {
        for (const width of [446, 1_000]) {
          await card(page, width, 800);
          await page.until("the card is that wide", `document.querySelector('[data-card]').offsetWidth === ${width}`);
          const frame = await boxOf(page, one("[data-card]"));
          for (const bar of bars) { const box = await boxOf(page, one(bar)); same([bar, width, box.x - frame.x, frame.right - box.right], [bar, width, 12, 12]); }
        }
      };
      await open(page, { ...items(user("Go"), agent("Done")), meta: { runtimeRecovery: { phase: "restarted", updatedAt: at }, piSessionFilePath: "/s.jsonl", asyncWorkSummary: work }, backgroundTasks: { older: 0, items: [task] } });
      await page.until("both bars", "document.querySelector('.recovery-banner') && document.querySelector('.bg-work')");
      await measure([".recovery-banner", ".bg-work", ".composer"]);
      await change(page, { meta: { archived: true } });
      await page.until("the bar of an archived Pickle", has(".restore-bar"));
      await measure([".restore-bar"]);
    }],
    ["everything about a bubble that is text grows with the text size, at once", async (page) => {
      // parity: P01-006, P01-054
      const table = "| a | b | c | d |\n|---|---|---|---|\n| 1111 | 2 | 3 | 4 |";
      await open(page, items(user("/skill:release Go"), agent(`One\n\nTwo\n\n- a\n- b\n\n## Head\n\nText \`code\`\n\n${fence(2)}\n\nEnd`), agent(table), system({ notifyType: "info", text: "x" })), TALL);
      await card(page, 600);
      const PARTS = [".bubble--agent p", ".bubble--agent li", ".bubble--agent h2", ".bubble--agent p code", ".bubble--agent pre", ".by-time", ".bubble-chip-name", ".bubble-chip-meta", ".notify-level", ".bubble--user p"];
      const read = async (): Promise<number[]> => page.evaluate(`(() => {
        const sizes = ${JSON.stringify(PARTS)}.map((name) => parseFloat(getComputedStyle(document.querySelector(name)).fontSize));
        const flat = [...document.querySelector('.bubble--agent .md').children].flatMap((node) => (node.matches('ul') ? [...node.children] : [node]));
        const gaps = flat.slice(1).map((node, index) => node.getBoundingClientRect().top - flat[index].getBoundingClientRect().bottom);
        return [...sizes, ...gaps, parseFloat(getComputedStyle(document.querySelector('li')).paddingLeft), document.querySelector('.by').getBoundingClientRect().width];
      })()`);
      await page.until("a table with room is a grid", "document.querySelectorAll('.md-card').length === 0");
      const before = await read();
      await scale(page, 1.3);
      (await read()).forEach((value, index) => near(value / before[index]!, 1.3, 0.01, `part ${index}: ${before[index]} to ${value}`));
      // 496 free is enough for four columns until they are counted at 1.3 times 440.
      await page.until("the table turned into cards", "document.querySelectorAll('.md-card').length === 1");
    }],
    ["another appearance recolors every bubble that is there, the hidden buttons as well", async (page) => {
      // parity: P01-007
      await open(page, items(user("Go **now**"), agent(`${LONG} **bold** \`code\``), agent(fence(2))), TALL);
      const PARTS: Array<[string, string, string]> = [
        [".bubble--user", "background-color", "user-bubble-background"], [".bubble--user p", "color", "user-bubble-text"], [".bubble--user strong", "color", "user-bubble-text-strong"],
        [".bubble--agent", "background-color", "agent-bubble-background"], [".bubble--agent p", "color", "text-body"], [".bubble--agent strong", "color", "text-primary"], [".bubble--agent p code", "color", "code-text"],
        [".md-code", "background-color", "code-block-background"], [".by-button.is-reply", "color", "text-secondary"], [REPORT, "color", "text-secondary"], [".by-time", "color", "text-tertiary"],
      ];
      const colors = async (): Promise<string[]> => Promise.all(PARTS.map(async ([selector, property]) => (await styleOf(page, one(selector), property))[0]!));
      const strokes = async (): Promise<string[]> => [...(await styleOf(page, one(".bubble--agent"), "box-shadow")), ...(await styleOf(page, one(REPORT), "box-shadow", "background-color"))];
      const [light, lines_] = [await colors(), await strokes()];
      await page.evaluate("(() => { document.documentElement.dataset.theme = 'dark'; })()");
      const dark = await colors();
      for (const [index, [selector, , name]] of PARTS.entries()) same([selector, dark[index]], [selector, await token(page, name)]);
      ok(dark.every((color, index) => color !== light[index]), `each changed: ${light} | ${dark}`);
      ok((await strokes()).every((line, index) => line !== lines_[index]), "the lines around them too");
    }],
    ["a theme's own bubble colors are the bubbles', and a reply keeps the general ones", async (page) => {
      await open(page, items(user("Text **bold** `code` [link](https://a.com)\n\n- one", { originatedBy: "main_agent" }), agent("Text **bold** `code` [link](https://a.com) [file](a.md)"), user(skill, { originatedBy: "pi_extension" }), agent(fence(2)), user(lines(9))), TALL);
      await wear(page, { name: "Night", colors: {
        "bubble.user.background": "#201008", "bubble.user.text": "#f0e0d0", "bubble.user.textStrong": "#ffffff", "bubble.user.textQuiet": "#a09080", "bubble.user.link": "#ffcc00", "bubble.user.code": "#00ffcc",
        link: "#aa00aa", "bubble.agent.background": "#eeddcc", "bubble.agent.border": "#cc0000", "codeBlock.background": "#112233", "codeBlock.border": "#445566", "codeBlock.text": "#778899",
      } });
      const color = async (selector: string, index = 0, property = "color"): Promise<string> => (await styleOf(page, one(selector, index), property))[0]!;
      // parity: P01-024
      await page.until("the theme is on", "getComputedStyle(document.querySelector('.bubble--user')).backgroundColor === 'rgb(32, 16, 8)'");
      same(await Promise.all([".bubble--user p", ".bubble--user li", ".bubble--user strong", ".bubble--user code", ".bubble--user a", ".bubble-origin"].map((part) => color(part))),
        ["rgb(240, 224, 208)", "rgb(240, 224, 208)", "rgb(255, 255, 255)", "rgb(0, 255, 204)", "rgb(255, 204, 0)", "rgb(160, 144, 128)"]);
      same(await Promise.all([".bubble-chip-name", ".bubble-chip-meta", ".bubble-chip .bubble-expand", ".bubble-expand > span"].map((part) => color(part))), ["rgb(255, 255, 255)", "rgb(160, 144, 128)", "rgb(240, 224, 208)", "rgb(240, 224, 208)"]);
      same(await page.evaluate("getComputedStyle(document.querySelector('.bubble--user li'), '::before').color"), "rgb(240, 224, 208)");
      same([await color(".bubble--agent p"), await color(".bubble--agent strong"), await color(".bubble--agent code")], [await token(page, "text-body"), await token(page, "text-primary"), await token(page, "code-text")]);
      // parity: P01-067
      const links = "[...document.querySelectorAll('.bubble--agent a')].map((node) => { const { color, cursor, textDecorationLine, textDecorationStyle } = getComputedStyle(node); return [color, cursor, textDecorationLine, textDecorationStyle].join(' '); })";
      same(await page.evaluate(links), Array(2).fill("rgb(170, 0, 170) pointer underline solid"));
      // parity: P01-010
      same([await color(".bubble--agent", 0, "background-color"), await color(".bubble--agent", 0, "box-shadow")], ["rgb(238, 221, 204)", "rgb(204, 0, 0) 0px 0px 0px 0.7px inset"]);
      same([await color(".md-code", 0, "background-color"), await color(".md-code", 0, "box-shadow"), await color(".md-code pre")], ["rgb(17, 34, 51)", "rgb(68, 85, 102) 0px 0px 0px 0.8px inset", "rgb(119, 136, 153)"]);
    }],
    ["the fill, padding, border and corners of a request, a reply and a message from a terminal", async (page) => {
      await open(page, items(user("Go"), agent("Done"), user("From there", { originatedBy: "pi_extension" }), user("From Picky", { originatedBy: "main_agent" })), TALL);
      // parity: P01-010
      same(await styleOf(page, one(".bubble--agent"), "padding", "background-color", "box-shadow", "border-radius"), ["8px 10px", await token(page, "agent-bubble-background"), `${await token(page, "agent-bubble-border")} 0px 0px 0px 0.7px inset`, "12px 12px 12px 4px"]);
      same((await boxOf(page, one(".bubble--agent"))).x - (await boxOf(page, one(".msgs"))).x, 12);
      // parity: P01-023
      same(await styleOf(page, one(".bubble--user"), "padding", "background-color", "box-shadow", "border-top-width", "border-radius"), ["8px 10px", await token(page, "user-bubble-background"), "none", "0px", "12px 12px 4px"]);
      // parity: P01-035
      same(await styleOf(page, one(".bubble--user", 1), "background-color"), [await colorOf(page, "color-mix(in srgb, var(--ds-color-surface2) 92%, transparent)")]);
      same(await page.evaluate("[...document.querySelectorAll('.bubble--user')].map((node) => node.innerText.trim().replace(/\\n+/g, ' / '))"), ["Go", "From there", "From Picky / From main agent"]);
    }],
    ["a long reply is there in full, its code as well", async (page) => {
      // parity: P01-011
      await open(page, items(user("Go"), agent(`${lines(40)}\n\n${fence(12)}`)), TALL);
      const shownText = await page.evaluate("document.querySelector('.bubble--agent').innerText") as string;
      same([shownText.includes("line 40"), shownText.split("line 12").length - 1, shownText.includes("not shown")], [true, 2, false]);
      same(await page.evaluate("document.querySelector('.bubble--agent .bubble-expand')"), null);
      near((await boxOf(page, one(".md-code"))).height, 12 * 15 + 16, 0.5, "twelve lines of code");
    }],
    ["a message without a text says what went wrong, or what it asks", async (page) => {
      // parity: P01-012
      const bare = (more: Item): Item => ({ kind: "agent_text", ...more });
      const question = { sessionId: "one", id: "q", method: "input", createdAt: time(0) };
      await open(page, items(user("Go"), bare({ errorMessage: "529 overloaded" }), bare({ question: { ...question, title: "Name", prompt: "Which name?" } }), bare({ question: { ...question, title: "Name" } }), bare({ question }), bare({ text: "aborted", errorMessage: "x", presentation: { code: "sessionCancelledByUser" } })), TALL);
      same(await text(page, ".bubble--agent"), ["529 overloaded", "Which name?", "Name", "Input requested", "Cancelled by user"]);
    }],
    ["the report button stands over the time, and in the corner of a message without one", async (page) => {
      // parity: P01-013
      await open(page, items(user("Go"), agent(LONG), system({ text: lines(9) })), TALL);
      await page.move({ x: 5, y: 5 });
      const [own, plain] = [one(REPORT), one(REPORT, 1)];
      await page.until("hidden at rest", `${hidden(own)} && ${hidden(plain)}`);
      await over(page, one(".bubble--agent"));
      await page.until("it shows", shown(own));
      const [button, at, bubble] = [await boxOf(page, own), await boxOf(page, one(".row--agent .by-time")), await boxOf(page, one(".bubble--agent"))];
      same([button.width, button.height, at.y - button.bottom, button.x - bubble.right], [22, 22, 3, 4]);
      same(await styleOf(page, own, "border-radius", "box-shadow"), ["6px", `${await colorOf(page, "color-mix(in srgb, var(--ds-color-border-subtle) 55%, transparent)")} 0px 0px 0px 0.5px inset`]);
      await over(page, one(".bubble--agent", 1));
      await page.until("the other one shows", shown(plain));
      const [corner, box] = [await boxOf(page, plain), await boxOf(page, one(".bubble--agent", 1))];
      same([corner.width, corner.height, corner.y - box.y, box.right - corner.right], [22, 22, 5, 5]);
      same(await page.evaluate(`${one(".row--agent", 1)}.querySelector('time, .is-reply')`), null);
      // Without a time beside it the bubble may take the whole column.
      await change(page, items(system({ text: WORDS })));
      await page.until("a long one", `${one(".bubble--agent")}.innerText.startsWith('word')`);
      same((await boxOf(page, one(".bubble--agent"))).width, 416);
    }],
    ["a reply offers its report from 150 characters on, on the button and in the menu", async (page) => {
      // parity: P01-014
      await open(page, items(user("Go"), agent("x".repeat(149)), agent("x".repeat(150))), TALL);
      same(await page.evaluate("[...document.querySelectorAll('.row--agent')].map((node) => node.querySelector('.is-report') !== null)"), [false, true]);
      same(await menuOn(page, one(".bubble--agent")), ["Copy Text", "Reply"]);
      await closeMenu(page);
      same(await menuOn(page, one(".bubble--agent", 1)), ["Copy Text", "Reply", "Open as Report"]);
    }],
    ["the report button says where the report opens: left, right, or a window", async (page) => {
      // parity: P01-016, P01-051
      await open(page, items(user("Go"), agent(LONG), system({ customType: "deploy", text: lines(12) })), { height: 900 });
      const [own, theirs] = [one(REPORT), one(".by-corner .is-report")];
      const look = async (symbol: "sidebar.left" | "sidebar.right" | "macwindow"): Promise<unknown[]> => [await page.evaluate(`[${own}, ${theirs}].map((node) => [node.dataset.side, node.title, node.getAttribute('aria-label')])`), await draws(page, own, symbol), await draws(page, theirs, symbol)];
      const beside = "Open in side panel";
      same(await look("sidebar.left"), [Array(2).fill(["left", beside, beside]), true, true]);
      await page.evaluate("__picky.store.update({ position: { side: 'left', anchorPercent: 50 } })");
      await page.until("the card is on the other side", `${own}.dataset.side === 'right'`);
      same(await look("sidebar.right"), [Array(2).fill(["right", beside, beside]), true, true]);
      await press(page, REPORT);
      await page.until("the report is beside the card, on its right", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('A reply that is long') && document.querySelector('.hud-side-panel').getBoundingClientRect().x > document.querySelector('[data-card]').getBoundingClientRect().right");
      await press(page, REPORT);
      await page.evaluate(`${theirs}.click()`);
      await page.until("the extension's", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('line 12')");
      // It has no lit state of its own, and closes the report all the same.
      await page.evaluate("document.activeElement.blur()");
      await page.move({ x: 5, y: 5 });
      await page.until("hidden again", `${hidden(theirs)} && ${theirs}.title === ${JSON.stringify(beside)}`);
      await page.evaluate(`${theirs}.click()`);
      await page.until("closed", "document.querySelector('.hud-side-panel') === null");
      await page.size(900, 760);
      await page.until("no room beside the card", `${own}.dataset.side === 'none'`);
      const [[[, first], [, second]], ...drawn] = await look("macwindow") as [string[][], boolean, boolean];
      same([first, second], Array(2).fill("Open this message as a report"));
      same(drawn, [true, true]);
      await press(page, REPORT);
      await page.until("a window was asked for", "__picky.source.sent.some(({ name }) => name === 'shell.openWindow')");
      const [asked] = await sent(page, "shell.openWindow") as Array<{ window: { kind: string; messageId: string } }>;
      same([asked!.window.kind, asked!.window.messageId, await page.evaluate("document.querySelector('.hud-side-panel')")], ["report", "m1", null]);
    }],
    ["while its report is beside the card the button stays, lit, and closes it", async (page) => {
      // parity: P01-017
      await open(page, items(user("Go"), agent(LONG)), { height: 900 });
      await page.move({ x: 5, y: 5 });
      const button = one(REPORT);
      const size = await boxOf(page, one(".bubble--agent"));
      await press(page, REPORT);
      await page.until("the report", has(".hud-side-panel .pn-report"));
      await page.evaluate("document.activeElement.blur()");
      same(await page.evaluate("document.querySelector('.bubble-unit:is([data-hover], :focus-within)')"), null);
      same([await page.evaluate(shown(button)), await page.evaluate(hidden(one(".row--agent .is-reply")))], [true, true]);
      same(await styleOf(page, button, "color", "background-color"), [await token(page, "accent-text"), await token(page, "accent-subtle")]);
      same(await page.evaluate(`[${button}.title, ${button}.getAttribute('aria-label'), ${button}.getAttribute('aria-pressed')]`), ["Close Panel", "Close Panel", "true"]);
      same(await boxOf(page, one(".bubble--agent")), size);
      await press(page, REPORT);
      await page.until("a second press closes it", "document.querySelector('.hud-side-panel') === null");
      same(await page.evaluate(`[${button}.title, ${button}.getAttribute('aria-pressed')]`), ["Open in side panel", "false"]);
    }],
    ["the menu of the right button offers what the message has, in the Mac's order", async (page) => {
      const long = lines(9);
      await open(page, items(user("Short"), agent(LONG), agent("Short"), user(long), user(fence(5)), command("/deploy staging"), system({ customType: "deploy", text: "\nfirst\n  second\n\nthird\n" }), { kind: "agent_text", text: "  \n" }, system({ notifyType: "info", text: "note" })), { height: 900 });
      await card(page, 446, 800);
      const [reply, request] = [(index: number) => one(".bubble--agent", index), (index: number) => one(".bubble--user", index)];
      const menu = async (node: string): Promise<string[]> => { const list = await menuOn(page, node); await closeMenu(page); return list; };
      // parity: P01-019
      same([await menu(reply(0)), await menu(reply(1))], [["Copy Text", "Reply", "Open as Report"], ["Copy Text", "Reply"]]);
      // Nothing to copy, to quote or to open.
      // parity: P01-020
      same([await noMenuOn(page, reply(2)), await noMenuOn(page, one(".notify"))], [true, true]);
      // parity: P01-036
      same([await menu(request(0)), await menu(request(1)), await menu(request(2)), await menu(request(3))], [["Copy Text", "Reply", "Edit in Composer"], ["Copy Text", "Reply", "Edit in Composer", "Open as Report"], ["Copy Text", "Reply", "Edit in Composer", "Open as Report"], ["Copy Text", "Reply", "Edit in Composer"]]);
      same(await page.evaluate("document.querySelector('.row--user .is-report')"), null);
      await menuOn(page, request(1));
      await choose(page, "Open as Report");
      await page.until("the whole request", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('line 9')");
      // parity: P01-100
      same(await menuOn(page, one(".xmsg")), ["Copy Text", "Open as Report"]);
      await choose(page, "Copy Text");
      same(await copied(page), "first\n  second\n\nthird");
      await menuOn(page, one(".xmsg"));
      await choose(page, "Open as Report");
      await page.until("its report", "document.querySelector('.hud-side-panel .pn-report')?.innerText.includes('third') && !document.querySelector('.hud-side-panel .pn-report').innerText.includes('line 9')");
    }],
    ["Copy Text takes the whole source whatever is selected, and Copy what is selected", async (page) => {
      const source = "First **words**.\n\n- `code`\n";
      await open(page, items(user("Go"), agent(source)), TALL);
      // parity: P01-020
      await menuOn(page, one(".bubble--agent"));
      await choose(page, "Copy Text");
      same(await copied(page), source);
      await page.evaluate("getSelection().selectAllChildren(document.querySelector('.bubble--agent strong'))");
      same(await menuOn(page, one(".bubble--agent p")), ["Copy", "Copy Text", "Reply", "Reply to Selection"]);
      await choose(page, "Copy Text");
      same(await copied(page), source);
      await page.evaluate("getSelection().selectAllChildren(document.querySelector('.bubble--agent strong'))");
      await menuOn(page, one(".bubble--agent p"));
      await choose(page, "Copy");
      same(await copied(page), "words");
    }],
    ["Reply quotes the whole reply from the button and the menu, or only what is selected", async (page) => {
      // parity: P01-021
      await open(page, items(user("Go"), agent("First words. Second words.")), TALL);
      const quotes = async (): Promise<unknown> => {
        await page.until("the quote", has(".composer-reply-text"));
        await compose(page, "And?");
        const before = (await sent(page, "session.send")).length;
        await page.key("Enter", { keyCode: 13, text: "\r" });
        await page.until("it was sent", `__picky.source.sent.filter(({ name }) => name === 'session.send').length > ${before} && document.querySelector('.composer-reply-text') === null`);
        return ((await sent(page, "session.send")).at(-1) as { replyTo: unknown }).replyTo;
      };
      await press(page, ".row--agent .is-reply");
      const whole = await quotes() as { role: string; excerpt: string };
      same([whole.role, whole.excerpt], ["assistant", "First words. Second words."]);
      await menuOn(page, one(".bubble--agent"));
      await choose(page, "Reply");
      same(await quotes(), whole);
      await page.evaluate("(() => { const words = document.createTreeWalker(document.querySelector('.bubble--agent p'), NodeFilter.SHOW_TEXT).nextNode(); getSelection().setBaseAndExtent(words, 0, words, 11); })()");
      await menuOn(page, one(".bubble--agent p"));
      await choose(page, "Reply to Selection");
      same((await quotes() as { excerpt: string }).excerpt, "First words");
    }],
    ["a reader finds the buttons of a bubble and its time without a pointer", async (page) => {
      // parity: P01-022
      await open(page, items(user("Go"), agent(LONG)), TALL);
      await page.move({ x: 5, y: 5 });
      const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ nodeId: string; ignored: boolean; role?: { value: string }; name?: { value: string }; childIds?: string[] }> };
      const byId = new Map(nodes.map((node) => [node.nodeId, node]));
      const inside = (id: string): typeof nodes => { const node = byId.get(id); return node ? [node, ...(node.childIds ?? []).flatMap(inside)] : []; };
      const group = nodes.filter(({ ignored, role }) => !ignored && role?.value === "group").map(({ nodeId }) => inside(nodeId)).find((list) => list.some(({ name }) => name?.value.startsWith("A reply that is long")))!;
      const spoken = group.filter(({ ignored }) => !ignored);
      same(spoken.filter(({ role }) => role?.value === "button").map(({ name }) => name!.value), ["Reply", "Open in side panel"]);
      ok(spoken.some(({ role, name }) => role?.value === "StaticText" && /^\d{1,2}:\d\d [AP]M$/.test(name!.value)), "the time it was sent");
      same(spoken.filter(({ name }) => ["12:59 PM", "\uc624\ud6c4 12:59"].includes(name?.value ?? "")), []);
    }],
    ["a long request folds to eight lines or 500 characters, and opens and folds in 0.16 s", async (page) => {
      await open(page, items(user(lines(12)), user("x".repeat(600)), user(`Look\n${fence(5)}`), user(`Look\n${fence(4)}`), user("Short")), TALL);
      const [bubble, button] = [one(".bubble--user"), one(".bubble--user .bubble-expand")];
      // parity: P01-025
      same(await page.evaluate("[...document.querySelectorAll('.bubble--user')].map((node) => node.querySelector('.bubble-expand')?.innerText ?? null)"), ["Show more", "Show more", "Show more", null, null]);
      same(await page.evaluate(`${bubble}.querySelector('.md').innerText`), `${lines(8)}...`);
      same(await page.evaluate(`${one(".bubble--user", 1)}.querySelector('.md').innerText`), `${"x".repeat(500)}...`);
      same(await page.evaluate(`[${button}.querySelector('svg').dataset.sfSymbol, ${button}.offsetHeight, ${button}.title]`), ["chevron.down", 22, "Show more"]);
      // The code itself is cut, before and after: the whole of it is in the report.
      // parity: P01-027
      const cut = `(() => { const node = ${one(".bubble--user", 2)}; return [node.querySelector('pre').innerText, node.querySelector('.cb-more').innerText]; })()`;
      same(await page.evaluate(cut), [lines(4), "Lines not shown: 1"]);
      await page.evaluate(`${one(".bubble--user", 2)}.querySelector('.bubble-expand').click()`);
      await frames(page);
      same(await page.evaluate(cut), [lines(4), "Lines not shown: 1"]);
      // parity: P01-027
      await menuOn(page, one(".bubble--user", 2));
      await choose(page, "Open as Report");
      await page.until("the whole code", `document.querySelector('.pn-report')?.innerText.includes(${JSON.stringify(lines(5))})`);
      // parity: P01-026
      const run = { duration: 160, easing: "ease-in-out", grows: true };
      same(await unfolding(page, button, bubble), run);
      same(await page.evaluate(`[${bubble}.querySelector('.md').innerText, ${button}.innerText, ${button}.querySelector('svg').dataset.sfSymbol]`), [lines(12), "Show less", "chevron.up"]);
      same(await unfolding(page, button, bubble), run);
      same(await page.evaluate(`[${bubble}.querySelector('.md').innerText, ${button}.innerText]`), [`${lines(8)}...`, "Show more"]);
      // Another message in its place, and the same one after the card was closed, are folded.
      await press(page, ".bubble-expand");
      await change(page, items(user(lines(11), { id: "other" })));
      await page.until("the other message", `document.querySelectorAll('.bubble--user').length === 1 && ${button}.innerText === 'Show more'`);
      await press(page, ".bubble-expand");
      await page.until("open", `${button}.innerText === 'Show less'`);
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("folded again", `document.querySelector('[data-card=one]:not(.is-opening) .bubble-expand')?.innerText === 'Show more'`);
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      same(await unfolding(page, button, bubble), null);
      await page.send("Emulation.setEmulatedMedia", { features: [] });
    }],
    ["the header of a skill, a command and a failed one", async (page) => {
      await open(page, items(user("/skill:release Prepare it"), user(skill, { originatedBy: "pi_extension" }), command("/deploy staging now"), command("/clear"), command("/deplyo", "failed")), TALL);
      const header = (index: number): Promise<string[]> => page.evaluate(`(() => { const bubble = ${one(".bubble--user", index)}; return [bubble.querySelector('.bubble-chip svg').dataset.sfSymbol, bubble.querySelector('.bubble-chip-name').innerText, bubble.querySelector('.bubble-chip-meta').innerText, bubble.querySelector('.md')?.innerText.trim() ?? '']; })()`);
      const colors = async (index: number): Promise<string[]> => [...(await styleOf(page, `${one(".bubble--user", index)}.querySelector('.bubble-chip svg')`, "color", "width")), ...(await styleOf(page, `${one(".bubble--user", index)}.querySelector('.bubble-chip-meta')`, "color"))];
      const [info, secondary, quiet, red] = await Promise.all(["info", "text-secondary", "user-bubble-text-quiet", "destructive-text"].map((name) => token(page, name))) as [string, string, string, string];
      // parity: P01-028
      same([await header(0), await header(1)], [["bolt.fill", "release", "Skill", "Prepare it"], ["bolt.fill", "release", "Skill", "Prepare it"]]);
      const [family, weight, size] = await styleOf(page, one(".bubble-chip-name"), "font-family", "font-weight", "font-size");
      same([family, weight, size], [(await styleOf(page, one(".bubble-chip-name", 2), "font-family"))[0], "500", "12px"]);
      ok(family!.includes("D2Coding"), `monospaced: ${family}`);
      same(await colors(0), [info, "13px", quiet]);
      // parity: P01-030
      same([await header(2), await header(3)], [["slash.circle", "deploy", "Command", "staging now"], ["slash.circle", "clear", "Command", ""]]);
      same(await colors(2), [secondary, "13px", quiet]);
      // parity: P01-031
      same(await header(4), ["exclamationmark.circle", "deplyo", "Failed", ""]);
      same(await colors(4), [red, "13px", red]);
    }],
    ["a header too long cuts the name alone, and ends in a chevron without words", async (page) => {
      // parity: P01-033
      await open(page, items(user(`/skill:${"long-name-".repeat(9)} Go`), user("/skill:release Go")), TALL);
      const parts = async (index: number): Promise<number[][]> => page.evaluate(`['svg', '.bubble-chip-name', '.bubble-chip-meta', '.bubble-expand'].map((part) => { const chip = ${one(".bubble-chip", index)}; const { left, right, width } = chip.querySelector(part).getBoundingClientRect(); const box = chip.getBoundingClientRect(); return [left - box.left, box.right - right, width]; })`);
      const [cut, whole] = [await parts(0), await parts(1)];
      same([cut[0]![0], cut[0]![2], cut[3]![1]], [0, 13, 0]);
      same([cut[0]![2], cut[2]![2], cut[3]![2]], [whole[0]![2], whole[2]![2], whole[3]![2]]);
      same(await page.evaluate("[...document.querySelectorAll('.bubble-chip-name')].map((node) => [node.scrollWidth > node.clientWidth, getComputedStyle(node).textOverflow])"), [[true, "ellipsis"], [false, "ellipsis"]]);
      same(await page.evaluate("[...document.querySelectorAll('.bubble-expand')].map((node) => [node.innerText.trim(), node.title, node.parentElement.className.includes('bubble-chip')])"), Array(2).fill(["", "Show more", true]));
      // The button is higher than the line and does not make it higher.
      near((await boxOf(page, one(".bubble-chip", 1))).height, (await boxOf(page, one(".bubble-chip-name", 1))).height, 0.5, "one line");
      same(await unfolding(page, one(".bubble-chip .bubble-expand", 1), one(".bubble--user", 1)), null);
      await page.until("the command as well", `${one(".bubble--user", 1)}.innerText.includes('/skill:release Go')`);
    }],
    ["who sent a request stands under its text, inside the bubble", async (page) => {
      // parity: P01-034
      await open(page, items(user("One", { originatedBy: "main_agent" }), user(lines(9), { originatedBy: "main_agent" }), user("Two")), TALL);
      same(await text(page, ".bubble-origin"), ["From main agent", "From main agent"]);
      const [label, words, bubble] = [await boxOf(page, one(".bubble-origin")), await boxOf(page, one(".bubble--user .md")), await boxOf(page, one(".bubble--user"))];
      same([label.y - words.bottom, label.x - bubble.x, bubble.bottom - label.bottom], [4, 10, 8]);
      ok((await boxOf(page, one(".bubble-expand"))).y > (await boxOf(page, one(".bubble-origin", 1))).bottom, "over the button");
      same((await styleOf(page, one(".bubble-origin"), "font-size", "font-weight")), ["10px", "500"]);
    }],
    ["Edit and Copy take a request as it was written, Reply only what its bubble shows", async (page) => {
      const whole = "Look at this\n/tmp/notes.md\npicky://meeting/m1?t=1:23\npicky://hub/meetings";
      await open(page, items(user(whole), command("/deploy staging"), user("/skill:release Go")), { ...TALL, table: { "session.send": "() => ({ ok: true, value: null })" } });
      const field = (): Promise<string> => page.evaluate("document.querySelector('.composer-editor').value");
      const pick = async (index: number, name: string): Promise<void> => { await menuOn(page, one(".bubble--user", index)); await choose(page, name); };
      // parity: P01-037
      await compose(page, "a draft");
      await pick(0, "Edit in Composer");
      await page.until("it replaced the draft", `document.querySelector('.composer-editor').value === ${JSON.stringify(whole)}`);
      await pick(0, "Copy Text");
      same(await copied(page), whole);
      for (const [index, words] of [[1, "/deploy staging"], [2, "/skill:release Go"]] as const) {
        await pick(index, "Edit in Composer");
        await page.until(words, `document.querySelector('.composer-editor').value === ${JSON.stringify(words)}`);
        await pick(index, "Copy Text");
        same([await field(), await copied(page)], [words, words]);
      }
      // parity: P01-036
      for (const from of ["menu", "button"]) {
        await (from === "menu" ? pick(0, "Reply") : press(page, ".row--user .is-reply"));
        await page.until("the quote", "document.querySelector('.composer-reply-text')?.textContent.includes('Look at this')");
        await page.click(".composer-editor");
        await page.key("Enter", { keyCode: 13, text: "\r" });
        await page.until("it was sent", "document.querySelector('.composer-reply-text') === null");
        const { excerpt } = ((await sent(page, "session.send")).at(-1) as { replyTo: { excerpt: string } }).replyTo;
        same([excerpt.includes("notes.md"), excerpt.includes("picky:")], [true, false]);
        await compose(page, "again");
      }
    }],
    ["links at the end of a request are lines under it, and a request of links alone has no bubble", async (page) => {
      await open(page, items(user("See picky://hub/usage\nand this\npicky://hub/meetings\npicky://settings/voice"), user("picky://hub/meetings\npicky://hub/inbox")), TALL);
      await page.until("the lines", "document.querySelectorAll('.rf-line').length === 4");
      // parity: P01-038
      same(await page.evaluate("[...document.querySelectorAll('.bubble--user')].map((node) => node.innerText.trim())"), ["See picky://hub/usage\nand this"]);
      const [bubble, ...rows] = [await boxOf(page, one(".bubble--user")), ...(await boxes(page, ".rf-line"))];
      ok(rows[0]!.y >= bubble!.bottom && rows[1]!.y >= rows[0]!.bottom, "a line each, under the bubble");
      // parity: P01-039
      same(await page.evaluate("[...document.querySelectorAll('.reference-links')].map((node) => [node.classList.contains('is-grouped'), node.querySelectorAll('.rf-line').length])"), [[false, 2], [true, 2]]);
      same([rows[1]!.y - rows[0]!.bottom, rows[3]!.y - rows[2]!.bottom], [2, 2]);
    }],
    ["the parts of a request stand 4 apart under each other, flush right", async (page) => {
      // parity: P01-040
      const screenContext = { capturedAt: time(0), screenshots: [{ path: "/tmp/a.png", label: "Main", widthInPixels: 1600, heightInPixels: 1000, isCursorScreen: true }], appName: "Safari" };
      const inboxItem = { id: "i1", title: "Weekly report" };
      const githubActivity = { items: [{ id: "g", kind: "comment", repo: "shop/web", number: 3, title: "Fix it", url: "https://github.com/shop/web/pull/3", author: "mina" }], repo: "shop/web", number: 3, url: "https://github.com/shop/web/pull/3", commentCount: 1, failedChecks: [], hasConflict: false };
      await open(page, items(user("Look\npicky://hub/meetings", { replyTo: { role: "assistant", excerpt: "Quoted words" }, inboxItem, screenContext }), user("the model's instruction", { githubActivity, inboxItem })), { ...TALL, table: PICTURES });
      await page.until("its parts", "document.querySelectorAll('.rf-line').length === 3 && document.querySelector('.screen-context-thumb img')");
      const list = await page.evaluate("(() => { const found = [...['.reply-quote-body', '.bubble-unit', '.screen-context-thumbs'].map((part) => document.querySelector(part)), ...[...document.querySelectorAll('.rf-line')].slice(0, 2)]; return found.map((node) => { const { top, bottom, right } = node.getBoundingClientRect(); return [top, bottom, right]; }); })()") as number[][];
      same(list.slice(1).map(([top], index) => Math.round(top! - list[index]![1]!)), [4, 4, 4, 4]);
      same((await boxOf(page, one(".bubble-unit"))).bottom, (await boxOf(page, one(".bubble--user"))).bottom);
      const edge = (await boxOf(page, one(".msgs"))).right - 12;
      for (const [, , right] of list) near(right!, edge, 0.5, "the right edge");
      same((await text(page, ".rf-line")).slice(0, 1), ["Weekly report"]);
      // A hand-off's text is the model's instruction: its line stands in place of the bubble.
      const line = await boxOf(page, one(".github-activity-line"));
      same([await page.evaluate("[document.querySelectorAll('.bubble--user').length, document.querySelector('.msgs').innerText.includes('instruction')]"), Math.round((await boxOf(page, one(".rf-line", 2))).y - line.bottom)], [[1, false], 4]);
      near(line.right, edge, 0.5, "the hand-off line");
    }],
    ["a request on its way is the same bubble at 60%", async (page) => {
      // parity: P01-041
      await open(page, items(user("Before"), agent("Fine.")));
      await answers(page, { "session.send": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" });
      const words = "A request of a few words that needs more than one line to be read, so that it could wrap another way.";
      await compose(page, words);
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the bubble", has(".pending-send .bubble--user"));
      const look = "(() => { const bubble = [...document.querySelectorAll('.bubble--user')].at(-1); let strength = 1; for (let node = bubble; node; node = node.parentElement) strength *= +getComputedStyle(node).opacity; const { width, height } = bubble.getBoundingClientRect(); return [strength, width, height, bubble.closest('.row').offsetHeight, getComputedStyle(bubble).backgroundColor]; })()";
      const before = await page.evaluate(look) as unknown[];
      same(before[0], 0.6);
      await change(page, items(user("Before"), agent("Fine."), user(words)));
      await page.evaluate("globalThis.__answer({ ok: true, value: null })");
      await page.until("it arrived", "document.querySelector('.pending-send') === null");
      same(await page.evaluate(look), [1, ...before.slice(1)]);
    }],
    ["the time shows beside the bubble's end while the pointer is on its row", async (page) => {
      await open(page, items(user("Go"), agent("Fine.")), TALL);
      const [asked, answered] = [one(".row--user .by-time"), one(".row--agent .by-time")];
      // parity: P01-042
      await page.move({ x: 5, y: 5 });
      await page.until("hidden at rest", `${hidden(asked)} && ${hidden(answered)}`);
      await over(page, one(".bubble--agent"));
      await page.until("the reply's shows alone", `${shown(answered)} && ${hidden(asked)}`);
      const inside = (row: string): Promise<number[]> => page.evaluate(`(() => { const row = document.querySelector('${row}'); const range = document.createRange(); range.selectNodeContents(row.querySelector('time')); const [words, bubble] = [range.getBoundingClientRect(), row.querySelector('.bubble').getBoundingClientRect()]; const line = row.querySelector('time').getBoundingClientRect(); return [words.left - bubble.right, bubble.left - words.right, bubble.bottom - line.bottom]; })()`);
      const [right, , low] = await inside(".row--agent");
      near(right!, 4, 0.5, "right of a reply");
      near(low!, 1, 0.1, "over its lower edge");
      const [, left, lowest] = await inside(".row--user");
      near(left!, 4, 0.5, "left of a request");
      near(lowest!, 1, 0.1, "over its lower edge");
      same(await styleOf(page, answered, "transition-duration", "animation-name"), ["0s", "none"]);
      await page.move({ x: 5, y: 5 });
      await page.until("gone with the pointer", hidden(answered));
      // parity: P01-043
      const clock = new Date(time(0));
      const words = (locale: string): string => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(clock).replace(/\s/g, " ");
      same((await text(page, ".row--user time")), [words("en-US")]);
      same(await styleOf(page, asked, "font-size", "color", "font-variant-numeric"), ["10.5px", await token(page, "text-tertiary"), "tabular-nums"]);
      await open(page, items(user("Go")), { ...TALL, lang: "ko" });
      same(await text(page, ".row--user time"), [words("ko-KR")]);
      ok(/^오[전후] \d{1,2}:\d\d$/.test(words("ko-KR")), words("ko-KR"));
    }],
    ["the buttons of a bubble stand over its time, 3 apart, in room that is kept", async (page) => {
      await open(page, items(user("Ok"), agent("Fine."), agent("x".repeat(150).replace(/(.{9})/g, "$1 ")), user("/skill:release Go"), agent(LONG.repeat(3))), TALL);
      const row = async (index: number): Promise<{ row: number; bubble: number; time: number }> => page.evaluate(`(() => { const row = ${one(".bubble-unit .row", index)}; return { row: row.offsetHeight, bubble: row.querySelector('.bubble').offsetHeight, time: row.querySelector('.by-time').offsetHeight }; })()`);
      // parity: P01-045
      const [reply, at] = [await boxOf(page, `${one(".row--agent")}.querySelector('.is-reply')`), await boxOf(page, `${one(".row--agent")}.querySelector('.by-time')`)];
      same([reply.width, reply.height, at.y - reply.bottom, reply.x - at.x], [22, 22, 3, 0]);
      const second = await page.evaluate(`['.is-reply', '.is-report', '.by-time'].map((part) => { const { top, bottom } = ${one(".row--agent", 1)}.querySelector(part).getBoundingClientRect(); return [top, bottom]; })`) as number[][];
      same([second[1]![0]! - second[0]![1]!, second[2]![0]! - second[1]![1]!], [3, 3]);
      const [own, ownTime] = [await boxOf(page, one(".row--user .is-reply")), await boxOf(page, one(".row--user time"))];
      near(own.right, ownTime.right, 0.5, "a request's is flush with the end of the time");
      // parity: P01-046
      for (const [index, buttons] of [[0, 1], [1, 1], [2, 2], [3, 1]] as const) {
        const { row: height, bubble, time: line } = await row(index);
        same([index, height], [index, Math.max(bubble, buttons * 25 + line)]);
      }
      const last = await row(4);
      same(last.row, last.bubble);
      const total = "document.querySelector('.room-scroll').scrollHeight";
      const before = await page.evaluate(total);
      for (const name of [".bubble--user", ".bubble--agent"]) { await over(page, one(name)); await frames(page); same(await page.evaluate(total), before); }
    }],
    ["rows that move under a pointer that rests take their buttons along", async (page) => {
      // parity: P01-048
      const settled = async (): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.bubble-unit')].flatMap((node, index) => (getComputedStyle(node.querySelector('.by-time')).opacity === '1' ? [String(index)] : []))");
      const scrolls = async (): Promise<void> => {
        await card(page, 446, 420);
        await page.until("the card scrolls", "(() => { const node = document.querySelector('.room-scroll'); node.scrollTop = 0; return node.offsetHeight < 420 && node.scrollHeight > node.clientHeight + 200; })()");
      };
      const long = items(user("Go"), agent(lines(12)), agent(lines(12)), agent(lines(12)));
      await open(page, long);
      await scrolls();
      const at = await boxOf(page, one(".bubble--agent"));
      await page.move({ x: at.x + 20, y: at.y + 40 });
      await page.until("the first reply's", `${shown(one(".bubble-unit .by-time", 1))}`);
      await page.evaluate("(() => { const next = document.querySelectorAll('.bubble--agent')[1]; document.querySelector('.room-scroll').scrollTop += next.getBoundingClientRect().top - document.querySelector('.bubble--agent').getBoundingClientRect().top; })()");
      await page.until("the second one's, without a move", shown(one(".bubble-unit .by-time", 2)));
      same(await settled(), ["2"]);
      // Behind the shell the pointer comes from its feed, which says nothing when a key scrolls.
      const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.pickyHud = { display: 'one', home: 'C:\\\\Users\\\\me', onPointer: (listener) => { (globalThis.__pointer ??= new Set()).add(listener); return () => globalThis.__pointer.delete(listener); }, setHitShapes() {}, setShown() {}, setKeyboard() {}, openExternal: (url) => { globalThis.__external = url; } };" }) as { identifier: string };
      try {
        await open(page, long);
        await scrolls();
        const place = await boxOf(page, one(".bubble--agent"));
        await page.evaluate(`for (const listener of globalThis.__pointer) listener({ x: ${place.x + 20}, y: ${place.y + 40} })`);
        await page.until("the first reply's", shown(one(".bubble-unit .by-time", 1)));
        await page.evaluate("(() => { const next = document.querySelectorAll('.bubble--agent')[1]; document.querySelector('.room-scroll').scrollTop += next.getBoundingClientRect().top - document.querySelector('.bubble--agent').getBoundingClientRect().top; })()");
        await page.until("the second one's", shown(one(".bubble-unit .by-time", 2)));
        same(await settled(), ["2"]);
      } finally {
        await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
      }
    }],
    ["the icon in the corner of an extension's message fades in and stays under the pointer", async (page) => {
      // parity: P01-050
      await open(page, items(user("Go"), system({ customType: "deploy", text: lines(12) })), TALL);
      await page.move({ x: 5, y: 5 });
      const icon = one(".by-corner .by-button");
      await page.until("hidden at rest", hidden(icon));
      same(await styleOf(page, icon, "width", "height", "color", "transition-property", "transition-duration", "transition-timing-function"), ["20px", "20px", await colorOf(page, "color-mix(in srgb, var(--ds-color-accent-text) 95%, transparent)"), "opacity", "0.12s", "ease-out"]);
      const [corner, box] = [await boxOf(page, icon), await boxOf(page, one(".xmsg"))];
      same([corner.y - box.y, box.right - corner.right], [4, 4]);
      await page.move({ x: box.x + 30, y: box.bottom - 12 });
      await page.until("over the message", shown(icon));
      await page.move({ x: corner.x + 10, y: corner.y + 10 });
      await page.until("on the icon", `document.querySelector('.by-corner .by-button[data-hover]') && ${shown(icon)}`);
      await page.move({ x: 5, y: 5 });
      await page.until("gone", hidden(icon));
    }],
    ["bubbles are as high when the card opens again, and when they come back into view", async (page) => {
      // parity: P01-008
      await open(page, items(user("Go"), agent(`${WORDS}\n\n| a | b |\n|---|---|\n| ${"words ".repeat(20)} | ${"more ".repeat(20)} |`), agent(lines(30)), agent(fence(12))));
      await card(page, 446, 420);
      const heights = "[...document.querySelectorAll('.bubble')].map((node) => node.getBoundingClientRect().height)";
      const [before, total] = [await page.evaluate(heights), await page.evaluate("document.querySelector('.room-scroll').scrollHeight")];
      const tops: number[] = [];
      for (const place of ["0", "node.scrollHeight", "0", "300", "node.scrollHeight"]) {
        await page.evaluate(`(() => { const node = document.querySelector('.room-scroll'); node.scrollTop = ${place}; })()`);
        await frames(page);
        same([await page.evaluate(heights), await page.evaluate("document.querySelector('.room-scroll').scrollHeight")], [before, total]);
        if (place === "0") tops.push((await boxOf(page, one(".bubble--agent"))).y);
      }
      same(tops[0], tops[1]);
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("open", "document.querySelector('[data-card=one]:not(.is-opening) .bubble--agent table')");
      same(await page.evaluate(heights), before);
    }],
  ]);
} finally {
  await site.close();
}
