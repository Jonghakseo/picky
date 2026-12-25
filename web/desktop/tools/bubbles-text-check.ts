#!/usr/bin/env tsx
/** Markdown, links, code, diagrams and tables in a bubble, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/bubbles-text-check.ts [name part ...]`. */
import { agent, change, has, items, lines, open, pause, press, sent, site, system, TALL, user } from "./card-kit";
import { boxes, boxOf, card, colorOf, copied, menuOn, nearAll, one, styleOf, tenths, token } from "./bubble-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

const CTRL = 2;
const md = (index = 0): string => one(".bubble--agent .md", index);
const reply = (page: Page, ...texts: string[]): Promise<void> => open(page, items(user("Go"), ...texts.map(agent)), TALL);
/** How far the pieces of a text are from each other, bullets one by one. */
const gaps = async (page: Page, index = 0): Promise<number[]> => tenths(await page.evaluate(`(() => { const flat = [...${md(index)}.children].flatMap((node) => (node.matches('ul') ? [...node.children] : [node])); return flat.slice(1).map((node, at) => node.getBoundingClientRect().top - flat[at].getBoundingClientRect().bottom); })()`));
/** The middle of some words, as a user would aim at them. */
const wordsAt = (page: Page, words: string, end: "start" | "end" | "middle" = "middle"): Promise<{ x: number; y: number }> => page.evaluate(`(() => { const all = document.createTreeWalker(document.querySelector('.msgs'), NodeFilter.SHOW_TEXT); for (let node = all.nextNode(); node; node = all.nextNode()) { const at = node.data.indexOf(${JSON.stringify(words)}); if (at < 0) continue; const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + ${words.length}); const { left, right, top, bottom } = range.getBoundingClientRect(); return { x: ${end === "start" ? "left + 1" : end === "end" ? "right - 1" : "(left + right) / 2"}, y: (top + bottom) / 2 }; } throw new Error("no such words"); })()`);
const drag = async (page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<string> => {
  // A press on what is selected would move the words instead.
  await page.evaluate("getSelection().removeAllRanges()");
  await page.drag(from, to, 12);
  await page.mouse("mouseReleased", to);
  return page.evaluate("getSelection().toString()");
};

try {
  await runChecks("bubbles-text", [
    ["headings, body, and lines of a text have the Mac's sizes", async (page) => {
      await reply(page, `# One\n\n## Two\n\n### Three\n\n#### Four\n\n###### Six\n\nBody ${"word ".repeat(40)}`);
      const type = (selector: string, index = 0): Promise<string[]> => styleOf(page, `${md()}.querySelectorAll("${selector}")[${index}]`, "font-size", "font-weight", "color");
      const primary = await token(page, "text-primary");
      // parity: P01-052
      same([await type("h1"), await type("h2"), await type("h3"), await type("h3", 1), await type("h3", 2), await type("p")], [["17px", "600", primary], ["15.5px", "600", primary], ["14px", "600", primary], ["14px", "600", primary], ["14px", "600", primary], ["13px", "400", await token(page, "text-body")]]);
      // parity: P01-053
      // The Mac's font has lines of 16 at 13 points, 20 at 17, 18 at 15.5 and 17 at 14; 1.30 times those.
      const height = async (selector: string): Promise<number> => parseFloat((await styleOf(page, `${md()}.querySelector("${selector}")`, "line-height"))[0]!);
      nearAll([await height("p"), await height("h1"), await height("h2"), await height("h3")], [20.8, 26, 23.4, 22.1], 0.02, "line heights");
      const paragraph = await boxOf(page, `${md()}.querySelector("p")`);
      const count = await page.evaluate(`(() => { const range = document.createRange(); range.selectNodeContents(${md()}.querySelector("p")); return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size; })()`) as number;
      ok(count >= 3, `it wraps: ${count} lines`);
      near(paragraph.height, count * 20.8, 0.1, "wrapped lines");
    }],
    ["blocks keep the Mac's distances, whatever stands before a heading or beside a box", async (page) => {
      // parity: P01-054
      const [code, table] = ["```\ncode\n```", "| a | b |\n|---|---|\n| 1 | 2 |"];
      await reply(page,
        `First.\n\nSecond.\n\n- one\n- two\n\nAfter.\n\n## Head\n\nText.\n\n${code}\n\nBetween.\n\n${table}\n\nEnd.`,
        `# One\n\n## Two\n\n- a\n- b\n\n### Three\n\n${code}\n\n${table}\n\n## Four\n\n${table}\n\n- c`);
      nearAll(await gaps(page), [10, 7, 3, 10, 18, 4, 8, 8, 8, 8], 0.1, "between unlike blocks");
      // A heading keeps its 18 after a heading, a list and a box; under one everything is 4 away.
      nearAll(await gaps(page, 1), [18, 4, 3, 18, 4, 8, 18, 4, 8], 0.1, "around headings");
    }],
    ["a bullet is a strong quiet dot with the text 14 beside it", async (page) => {
      // parity: P01-055
      await open(page, items(user("- mine"), agent(`- ${"word ".repeat(40)}\n- two`)), TALL);
      const mark = (selector: string): Promise<string[]> => page.evaluate(`(() => { const { content, color, fontWeight, fontSize, left, position } = getComputedStyle(document.querySelector('${selector} li'), '::before'); return [content, color, fontWeight, fontSize, left, position]; })()`);
      same(await mark(".bubble--agent"), ['"•"', await token(page, "text-secondary"), "600", "13px", "0px", "absolute"]);
      same((await mark(".bubble--user"))[1], await token(page, "user-bubble-text"));
      const lefts = await page.evaluate(`(() => { const item = ${md()}.querySelector('li'); const range = document.createRange(); range.selectNodeContents(item); return [...new Set([...range.getClientRects()].filter(({ width }) => width > 5).map(({ left }) => Math.round((left - item.getBoundingClientRect().left) * 10) / 10))]; })()`);
      same(lefts, [14]);
    }],
    ["bold is brighter, code is 12 points in its tint wherever it stands, and has no chip", async (page) => {
      // parity: P01-056
      await reply(page, "# Title `inHeading`\n\nBody **bold** *slanted* ~~gone~~ `code` **`strong`** [`linked`](https://a.com)");
      const [primary, body, tint, link] = [await token(page, "text-primary"), await token(page, "text-body"), await token(page, "code-text"), await token(page, "link")];
      const look = (selector: string, ...names: string[]): Promise<string[]> => styleOf(page, `${md()}.querySelector("${selector}")`, ...names);
      ok(primary !== body, "two colors");
      same([await look("strong", "font-weight", "color", "font-size"), await look("em", "font-style", "color"), await look("del", "text-decoration-line")], [["600", primary, "13px"], ["italic", body], ["line-through"]]);
      const mono = (await look("p > code", "font-family"))[0]!;
      ok(mono.includes("D2Coding"), mono);
      const code = ["font-size", "font-weight", "color", "font-family", "background-color", "padding", "box-shadow"];
      const plain = ["12px", "400", tint, mono, "rgba(0, 0, 0, 0)", "0px", "none"];
      same([await look("p > code", ...code), await look("h1 code", ...code), await look("strong code", ...code)], [plain, plain, ["12px", "600", ...plain.slice(2)]]);
      // Code inside a link is the link's words.
      same(await look("a code", "color", "font-size", "font-family"), [link, "13px", (await look("p", "font-family"))[0]]);
    }],
    ["Korean breaks at spaces, in a bubble and in a table", async (page) => {
      // parity: P01-059
      const words = "명시적으로 저장한 규칙과 결정을 다시 찾아보는 곳이에요 ".repeat(6).trim();
      await reply(page, words, `| 이름 | 설명 |\n|---|---|\n| 장기 기억 | ${words} |`);
      const broken = (node: string): Promise<{ lines: number; inside: string[] }> => page.evaluate(`(() => {
        const text = document.createTreeWalker(${node}, NodeFilter.SHOW_TEXT).nextNode(); const range = document.createRange(); const inside = []; let lines = 1; let top;
        for (let at = 0; at < text.data.length; at += 1) { if (text.data[at] === ' ') continue; range.setStart(text, at); range.setEnd(text, at + 1); const now = Math.round(range.getBoundingClientRect().top); if (top !== undefined && now > top + 5) { lines += 1; if (text.data[at - 1] !== ' ') inside.push(text.data.slice(at - 2, at + 2)); } top = now; }
        return { lines, inside };
      })()`);
      const [bubble, cell] = [await broken(`${md()}.querySelector("p")`), await broken(`${md(1)}.querySelectorAll("td")[1]`)];
      ok(bubble.lines > 2 && cell.lines > 2, `both wrap: ${bubble.lines}, ${cell.lines}`);
      same([bubble.inside, cell.inside], [[], []]);
    }],
    ["a drag selects through headings, paragraphs and bullets, and stops at tables and code", async (page) => {
      // parity: P01-062
      await reply(page, "# Alpha\n\nBravo [charlie](docs/a.md) delta\n\n- echo\n- foxtrot\n\n```\ngolf\nhotel\n```\n\nindia\n\n| juliet | kilo |\n|---|---|\n| lima | mike |\n\nnovember", "oscar");
      const from = await wordsAt(page, "Alpha", "start");
      same((await drag(page, from, await wordsAt(page, "foxtrot", "end"))).split(/\n+/).map((line) => line.trim()), ["Alpha", "Bravo charlie delta", "echo", "foxtrot"]);
      const past = (await drag(page, from, await wordsAt(page, "november"))).split(/\n+/).filter(Boolean);
      same(past, ["Alpha", "Bravo charlie delta", "echo", "foxtrot"]);
      const code = await drag(page, await wordsAt(page, "golf", "start"), await wordsAt(page, "oscar"));
      same(code.trim().split("\n"), ["golf", "hotel"]);
      same((await drag(page, await wordsAt(page, "lima", "start"), await wordsAt(page, "november"))).trim(), "lima");
      same((await drag(page, await wordsAt(page, "india", "start"), await wordsAt(page, "oscar"))).trim(), "india");
      // A link's words are text to a drag, and letting go on them is no click.
      same((await drag(page, await wordsAt(page, "charlie", "start"), await wordsAt(page, "charlie", "end"))).trim().length >= 5, true);
      same((await drag(page, await wordsAt(page, "Bravo", "start"), await wordsAt(page, "delta", "end"))).trim(), "Bravo charlie delta");
      same(await sent(page, "shell.openFile"), []);
      // The right button leaves the selection as it is.
      const kept = await page.evaluate("getSelection().toString()");
      same((await menuOn(page, one(".bubble--agent p")))[0], "Copy");
      same(await page.evaluate("getSelection().toString()"), kept);
    }],
    ["a click in a text draws no ring, and the keys work on while something is selected", async (page) => {
      // parity: P01-063
      await reply(page, "Alpha bravo charlie.\n\n```\ndelta\n```");
      for (const words of ["Alpha", "delta"]) {
        await page.click(await wordsAt(page, words));
        same(await page.evaluate("[...document.querySelectorAll('.bubble--agent, .bubble--agent *')].filter((node) => { const { outlineStyle, outlineWidth } = getComputedStyle(node); return outlineStyle !== 'none' && outlineWidth !== '0px'; }).length"), 0);
      }
      const selected = await drag(page, await wordsAt(page, "Alpha", "start"), await wordsAt(page, "charlie", "end"));
      ok(selected.includes("bravo"), selected);
      await page.key("Enter", { keyCode: 13 });
      await page.until("Return goes to the composer", "document.activeElement?.matches('.composer-editor')");
      await page.type("typed");
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "typed");
      await drag(page, await wordsAt(page, "Alpha", "start"), await wordsAt(page, "charlie", "end"));
      await page.key("w", { code: "KeyW", keyCode: 87, modifiers: CTRL });
      await page.until("Ctrl+W closes the card", "document.querySelector('[data-card]') === null");
    }],
    ["numbers, dates, addresses and quotes stay the text they are", async (page) => {
      // parity: P01-066
      const words = "Call 010-1234-5678 on 2026-05-03 at Main St. 1, \"now\" -- it's teh 3...";
      await reply(page, words);
      same(await page.evaluate(`${md()}.innerText`), words);
      same(await page.evaluate(`${md()}.querySelectorAll('a, button, [role=link]').length`), 0);
    }],
    ["what cannot be read as Markdown shows as it was written, and nothing at all keeps a line", async (page) => {
      // parity: P01-069
      await reply(page, "[broken](\n\n**open\n\n| a |\n|", "```\n\n```", "```\nnever closed", "<table><tr>");
      same((await page.evaluate(`${md()}.innerText`) as string).split(/\n+/), ["[broken](", "**open", "| a |", "|"]);
      near((await boxOf(page, `${md(1)}.querySelector(".md-code")`)).height, 15 + 16, 0.5, "an empty block of code");
      same([await page.evaluate(`${md(2)}.innerText.trim()`), await page.evaluate(`${md(3)}.innerText`)], ["never closed", "<table><tr>"]);
      await change(page, items(user("Go"), agent("")));
      await page.until("an empty reply", "document.querySelectorAll('.bubble--agent').length === 1");
      ok((await boxOf(page, one(".bubble--agent"))).height >= 16, "is still a bubble");
    }],
    ["web and mail links leave for their app, picky links stay inside, and other schemes are text", async (page) => {
      await reply(page, "[web](https://example.com/guide) [mail](mailto:mina@example.com?subject=Hi) mina@example.org [hub](picky://hub/meetings) [run](ms-msdt:/id) [js](javascript:alert(1))");
      await page.evaluate("(() => { globalThis.__opened = []; globalThis.open = (url) => { __opened.push(url); return null; }; })()");
      const click = (words: string): Promise<void> => page.evaluate(`[...${md()}.querySelectorAll('a')].find((node) => node.textContent === ${JSON.stringify(words)}).click()`);
      // parity: P01-070
      for (const words of ["web", "mail", "mina@example.org"]) await click(words);
      same(await page.evaluate("__opened"), ["https://example.com/guide", "mailto:mina@example.com?subject=Hi", "mailto:mina@example.org"]);
      same(await page.evaluate(`[...${md()}.querySelectorAll('a')].map((node) => node.textContent)`), ["web", "mail", "mina@example.org", "hub"]);
      // parity: P01-071
      await click("hub");
      same([await sent(page, "shell.openLink"), await page.evaluate("__opened.length")], [[{ url: "picky://hub/meetings" }], 3]);
    }],
    ["a path opens the file it names, written as Windows or as a Mac writes it", async (page) => {
      // parity: P01-072
      await reply(page, "[a](C:\\shop\\.pi\\a.md) [b](C:/shop/b.md) [c](file:///C:/shop/my%20c.md) [d](~/d.md) [e](/tmp/e.md#part) [f](<C:\\Program Files (x86)\\f.md>) [g](docs/my%20g.md)");
      same(await page.evaluate(`${md()}.querySelectorAll('.md-file-link').length`), 7);
      for (let index = 0; index < 7; index += 1) await page.evaluate(`${md()}.querySelectorAll('.md-file-link')[${index}].click()`);
      same((await sent(page, "shell.openFile") as Array<{ path: string }>).map(({ path }) => path), ["C:\\shop\\.pi\\a.md", "C:/shop/b.md", "C:/shop/my c.md", "~/d.md", "/tmp/e.md", "C:\\Program Files (x86)\\f.md", "docs/my g.md"]);
      // With the keyboard too.
      await page.evaluate(`${md()}.querySelector('.md-file-link').focus()`);
      await page.key("Enter", { keyCode: 13 });
      same((await sent(page, "shell.openFile")).length, 8);
    }],
    ["a link that opens nothing says why: gone, no such place, or refused", async (page) => {
      const refuse = (code: string): string => `{ ok: false, error: { code: '${code}', message: 'm', uncertain: false } }`;
      await open(page, { ...items(user("Go"), agent("[gone](docs/gone.md) [refused](/tmp/locked.md) [nowhere](//server/a.md) [part](#part) [here](docs/here.md)")), meta: { cwd: "/Users/me/shop" } }, { table: { "shell.openFile": `({ path }) => (path.includes('gone') ? ${refuse("notFound")} : path.includes('locked') ? ${refuse("failed")} : { ok: true, value: null })` } });
      const asked = async (words: string): Promise<string[]> => {
        await page.evaluate(`[...${md()}.querySelectorAll('a')].find((node) => node.textContent === '${words}').click()`);
        await page.until("why not", has(".hud-dialog"));
        const said = await page.evaluate("document.querySelector('.hud-dialog').innerText.split(/\\n+/).map((line) => line.trim()).filter(Boolean)") as string[];
        await page.evaluate("[...document.querySelectorAll('.hud-dialog button')].at(-1).click()");
        await page.until("Close closes it", "document.querySelector('.hud-dialog') === null");
        return said;
      };
      // parity: P01-074
      same(await asked("gone"), ["File not found", "Check whether the file was moved or deleted.", "/Users/me/shop/docs/gone.md", "Close"]);
      // parity: P01-075
      const unresolved = "This link cannot be resolved. Ask for a link with the full file path.";
      const [nowhere, refused] = [await asked("nowhere"), await asked("refused")];
      same([nowhere[0], refused[0]], ["Cannot open link", "Cannot open link"]);
      same([nowhere.slice(1), refused.slice(1), (await asked("part")).slice(1)], [[unresolved, "//server/a.md", "Close"], ["Try opening this file in File Explorer.", "/tmp/locked.md", "Close"], [unresolved, "#part", "Close"]]);
      // parity: P01-073
      // The path goes as written with the Pickle it belongs to, and the folder is looked up at the click.
      await page.evaluate(`[...${md()}.querySelectorAll('a')].find((node) => node.textContent === 'here').click()`);
      same((await sent(page, "shell.openFile")).at(-1), { sessionId: "one", path: "docs/here.md" });
      await change(page, { meta: { cwd: "/Users/me/other" } });
      await page.until("another folder", "document.querySelector('.cx-line')?.innerText.includes('other')");
      same((await asked("gone"))[2], "/Users/me/other/docs/gone.md");
      await change(page, { meta: { cwd: "" } });
      await pause(1_000);
      same((await asked("here")).slice(0, 3), ["Cannot open link", unresolved, "docs/here.md"]);
    }],
    ["a block of code is a plain box as wide as its longest line, which scrolls when it is wider than the bubble", async (page) => {
      await reply(page, `Words that make the bubble wider than the code is, by far.\n\n\`\`\`ts\nconst a = 1;\n  b\n\`\`\``, `\`\`\`\n${"long ".repeat(60)}\nshort\n\`\`\``);
      // parity: P01-076
      const [box, pre] = [`${md()}.querySelector('.md-code')`, `${md()}.querySelector('pre')`];
      same(await styleOf(page, box, "border-radius", "background-color", "box-shadow"), ["7px", await token(page, "code-block-background"), `${await token(page, "code-block-border")} 0px 0px 0px 0.8px inset`]);
      same(await styleOf(page, pre, "font-size", "padding", "color", "font-weight"), ["12px", "8px", await token(page, "code-block-text"), "400"]);
      ok((await styleOf(page, pre, "font-family"))[0]!.includes("D2Coding"), "monospaced");
      const longest = await page.evaluate(`(() => { const range = document.createRange(); range.selectNodeContents(${pre}.querySelector('code')); return Math.max(...[...range.getClientRects()].map(({ width }) => width)); })()`) as number;
      near((await boxOf(page, box)).width, longest + 16, 0.5, "as wide as its longest line");
      same(await page.evaluate(`[${box}.innerText, ${box}.querySelectorAll('button').length]`), ["const a = 1;\n  b", 0]);
      const [wide, text] = [await boxOf(page, `${md(1)}.querySelector('.md-code')`), await boxOf(page, md(1))];
      same(wide.width, 356 - 20);
      same(wide.width, text.width);
      // parity: P01-077
      const bar = (index: number): Promise<unknown[]> => page.evaluate(`(() => { const node = ${md(index)}.querySelector('pre'); const { overflowX } = getComputedStyle(node); return [overflowX, node.scrollWidth > node.clientWidth, node.scrollHeight > node.clientHeight]; })()`);
      same([await bar(0), await bar(1)], [["auto", false, false], ["auto", true, false]]);
      const at = await boxOf(page, `${md(1)}.querySelector('pre')`);
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x + 40, y: at.y + 12, deltaX: 120, deltaY: 0 });
      await page.until("it scrolled inside its box", `${md(1)}.querySelector('pre').scrollLeft > 50`);
      same(await boxOf(page, `${md(1)}.querySelector('.md-code')`), wide);
      // Its bar shows under the pointer, in the padding under the code.
      const thickness = (selector: string): Promise<number> => page.evaluate(`(() => { const node = ${md(1)}.querySelector('${selector}'); return node.offsetHeight - node.clientHeight; })()`);
      const high = (await boxOf(page, `${md(1)}.querySelector('pre')`)).height;
      await page.move({ x: at.x + 40, y: at.y + 12 });
      await page.until("a bar", `${md(1)}.querySelector('pre').matches('[data-hover]')`);
      same([await thickness("pre"), (await boxOf(page, `${md(1)}.querySelector('pre')`)).height], [8, high]);
      await page.move({ x: 5, y: 5 });
      await page.until("no bar", `!${md(1)}.querySelector('pre').matches('[data-hover]')`);
      same([await thickness("pre"), high], [0, 2 * 15 + 16]);
    }],
    ["code in a notice is cut after four lines and counts the rest", async (page) => {
      // parity: P01-079
      await open(page, items(user("Go"), system({ notifyType: "info", text: `\`\`\`\n${lines(4)}\n\`\`\`` }), system({ notifyType: "info", text: `\`\`\`\n${lines(7).replace("line 2", "long ".repeat(60))}\n\`\`\`` }), user(`Look\n\`\`\`\n${lines(6)}\n\`\`\``)), TALL);
      same(await page.evaluate("[...document.querySelectorAll('.notify')].map((node) => node.querySelector('.cb-more')?.innerText ?? null)"), [null, null]);
      await page.evaluate("document.querySelectorAll('.notify')[1].querySelector('.notify-expand').click()");
      await page.until("open", "document.querySelectorAll('.notify')[1].querySelector('.cb-more')?.innerText === 'Lines not shown: 3'");
      same(await page.evaluate("document.querySelectorAll('.notify')[1].querySelector('pre').innerText"), lines(4).replace("line 2", "long ".repeat(60)));
      const code = await boxOf(page, "document.querySelectorAll('.notify')[1].querySelector('pre')");
      await page.move({ x: code.x + 20, y: code.y + 12 });
      await page.until("under the pointer", "document.querySelectorAll('.notify')[1].querySelector('pre[data-hover]')");
      same(await page.evaluate("(() => { const node = document.querySelectorAll('.notify')[1].querySelector('pre'); return [node.scrollWidth > node.clientWidth, node.offsetHeight - node.clientHeight]; })()"), [true, 0]);
      const more = one(".bubble--user .cb-more");
      same((await boxOf(page, more)).height, 20);
      same([await page.evaluate(`${more}.innerText`), ...(await styleOf(page, more, "background-color", "color", "font-size"))], ["Lines not shown: 2", await token(page, "code-block-footer"), await token(page, "text-tertiary"), "10.5px"]);
      same(await page.evaluate(`${more}.querySelector('svg') !== null`), true);
    }],
    ["a diagram is drawn in the frame of code, turns into its source and back, and starts as a drawing again", async (page) => {
      const source = "graph TD\n  A[Start] --> B[End]\n  B --> C[After the end]\n  C --> D[And after that]";
      const fence = (words: string): string => `\`\`\`mermaid\n${words}\n\`\`\``;
      await reply(page, fence(source), fence("nonsense {{{"), "```\ncode\n```");
      const frame = `${md()}.querySelector('.md-mermaid')`;
      await page.until("the drawing", `${frame}?.querySelector('svg text')`);
      const like = ["border-radius", "background-color", "box-shadow"];
      // parity: P01-080
      same(await styleOf(page, frame, ...like), await styleOf(page, `${md(2)}.querySelector('.md-code')`, ...like));
      same(await page.evaluate(`${frame}.innerText.includes('graph TD')`), false);
      // parity: P01-081
      const plain = `${md(1)}.querySelector('.md-code')`;
      same([await page.evaluate(`[${plain}.innerText, ${md(1)}.querySelector('.md-mermaid')]`), await styleOf(page, plain, ...like), await styleOf(page, `${plain}.querySelector('pre')`, "font-size", "padding")], [["nonsense {{{", null], await styleOf(page, `${md(2)}.querySelector('.md-code')`, ...like), ["12px", "8px"]]);
      // parity: P01-082
      const [toggle, bubble] = [`${frame}.querySelector('.md-mermaid-toggle')`, one(".bubble--agent")];
      const drawn = await boxOf(page, bubble);
      const label = await page.evaluate(`${toggle}.innerText`);
      await page.evaluate(`${toggle}.click()`);
      await page.until("its source", `${frame}.querySelector('.md-mermaid-source')?.innerText.trim() === ${JSON.stringify(source)}`);
      const asSource = await boxOf(page, bubble);
      ok(asSource.height < drawn.height, `the bubble has the size of what is in it: ${drawn.height}, ${asSource.height}`);
      ok(await page.evaluate(`${toggle}.innerText`) !== label, "another word on the button");
      await page.evaluate(`${toggle}.click()`);
      await page.until("the drawing again", `${frame}.querySelector('svg text') && !${frame}.querySelector('.md-mermaid-source')`);
      same([(await boxOf(page, bubble)).height, await page.evaluate(`${toggle}.innerText`)], [drawn.height, label]);
      await page.evaluate(`${toggle}.click()`);
      await page.until("its source", `${frame}.querySelector('.md-mermaid-source')`);
      await press(page, ".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("a drawing when it opens again", `document.querySelector('[data-card=one]:not(.is-opening)') && ${frame}?.querySelector('svg text') && !${frame}.querySelector('.md-mermaid-source')`);
    }],
    ["columns are as wide as their words, and share the spare width when there is too much", async (page) => {
      const cells = (rows: string[][]): string => rows.map((row, index) => `| ${row.join(" | ")} |${index === 0 ? `\n|${row.map(() => "---").join("|")}|` : ""}`).join("\n");
      await reply(page, cells([["Name", "A longer header"], ["short", "x"], ["a few words", "**bold words** here"]]), cells([["One", "Two", "Three"], ["alpha beta gamma delta", "alpha beta gamma delta epsilon zeta eta theta iota", "unbreakableword"]]));
      /** Of each column: its width, that of its widest cell on one line, and that of its longest word, padding included. */
      const columns = (index: number): Promise<Array<[number, number, number]>> => page.evaluate(`(() => {
        const table = ${md(index)}.querySelector('table'); const grid = [...table.rows]; const probe = document.createElement('div'); probe.style.cssText = 'position:absolute;visibility:hidden;font:inherit;overflow-wrap:normal'; table.closest('.md').append(probe);
        const measure = (cell, width) => { probe.innerHTML = cell.innerHTML; probe.style.width = width; probe.style.fontWeight = getComputedStyle(cell).fontWeight; probe.style.whiteSpace = width === 'max-content' ? 'nowrap' : 'normal'; return probe.getBoundingClientRect().width + 16; };
        const found = [...grid[0].cells].map((head, column) => [head.getBoundingClientRect().width, ...['max-content', 'min-content'].map((width) => Math.max(...grid.map((row) => measure(row.cells[column], width))))]);
        probe.remove(); return found;
      })()`);
      // parity: P01-084
      for (const [width, natural] of await columns(0)) near(width, natural, 1.5, "a column that fits");
      ok((await page.evaluate(`[...${md()}.querySelectorAll('tr')].map((row) => row.getBoundingClientRect().height)`) as number[]).every((height) => height < 40), "every row is one line");
      // parity: P01-085
      const squeezed = await columns(1);
      const [free, wanted] = [336 - squeezed.reduce((sum, [, , least]) => sum + least, 0), squeezed.reduce((sum, [, natural, least]) => sum + natural - least, 0)];
      ok(free > 0 && free < wanted, `too wide, but every word fits: ${free} of ${wanted}`);
      for (const [width, natural, least] of squeezed) {
        ok(width >= least - 0.5, `never under its longest word: ${width}, ${least}`);
        near(width, least + (free * (natural - least)) / wanted, 3, "its part of the spare width");
      }
    }],
    ["a grid no column of which can shrink scrolls, with a bar under the pointer alone", async (page) => {
      // parity: P01-086
      await reply(page, `| a | b |\n|---|---|\n| ${"x".repeat(60)} | ${"y".repeat(60)} |\n\nAfter`);
      const grid = `${md()}.querySelector('.md-table-scroll')`;
      const look = (): Promise<unknown[]> => page.evaluate(`(() => { const node = ${grid}; return [node.scrollWidth > node.clientWidth, node.offsetHeight - node.clientHeight, node.closest('.bubble').offsetHeight, document.querySelectorAll('.md-card').length]; })()`);
      const [, , height] = await look();
      same(await look(), [true, 0, height, 0]);
      const at = await boxOf(page, grid);
      same(at.width, 336);
      await page.move({ x: at.x + 40, y: at.y + 12 });
      await page.until("the pointer is there", `${grid}.matches('[data-hover]')`);
      same(await look(), [true, 8, height, 0]);
      await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x + 40, y: at.y + 12, deltaX: 120, deltaY: 0 });
      await page.until("it scrolled", `${grid}.scrollLeft > 50`);
    }],
    ["no table moves under the pointer: one that fits gets no bar, one that does not gets it under its outline", async (page) => {
      // parity: P01-086, P01-090
      await reply(page, "| a | b |\n|---|---|\n| 1 | 2 |", `| a | b |\n|---|---|\n| ${"x".repeat(60)} | ${"y".repeat(60)} |`);
      for (const [index, overflows] of [[0, false], [1, true]] as const) {
        const scroller = `${md(index)}.querySelector('.md-table-scroll')`;
        // The box that draws the outline, whichever it is, the bubble, and the last row.
        const look = `(() => { const outlined = [...${md(index)}.querySelectorAll('.md-table, .md-table *')].filter((node) => getComputedStyle(node).boxShadow !== 'none'); return JSON.stringify([...outlined, ${one(".bubble--agent", index)}, ${md(index)}.querySelector('tr:last-child')].map((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return [x, y, width, height]; })); })()`;
        await page.move({ x: 5, y: 5 });
        await page.until("at rest", `!${scroller}.matches('[data-hover]')`);
        const rest = await page.evaluate(look) as string;
        same((JSON.parse(rest) as unknown[]).length, 3);
        const table = await boxOf(page, `${md(index)}.querySelector('table')`);
        near((JSON.parse(rest) as number[][])[0]![3]!, table.height, 0.1, "the outline is as high as the table");
        // Every frame from before the pointer comes until after it is there.
        await page.evaluate(`(() => { globalThis.__looks = new Set(); globalThis.__hovered = 0; const step = () => { __looks.add(${look}); if (${scroller}.matches('[data-hover]')) __hovered += 1; if (__hovered < 10) requestAnimationFrame(step); }; step(); })()`);
        await page.move({ x: table.x + 20, y: table.y + 12 });
        await page.until("ten frames under the pointer", "__hovered >= 10");
        same(await page.evaluate("[...__looks]"), [rest]);
        same(await page.evaluate(`[${scroller}.scrollWidth > ${scroller}.clientWidth, ${scroller}.offsetHeight - ${scroller}.clientHeight]`), [overflows, overflows ? 8 : 0]);
      }
    }],
    ["a diagram wider than the bubble has its bar under the pointer alone, in the padding under it", async (page) => {
      const nodes = Array.from({ length: 9 }, (_, index) => `N${index}[Step number ${index}]`).join(" --> ");
      await reply(page, `\`\`\`mermaid\ngraph LR\n  ${nodes}\n\`\`\``);
      const scroller = `${md()}.querySelector('.md-mermaid-scroll')`;
      await page.until("the drawing", `${scroller}?.querySelector('svg text')`);
      await page.move({ x: 5, y: 5 });
      await page.until("at rest", `!${scroller}.matches('[data-hover]')`);
      const look = (): Promise<unknown[]> => page.evaluate(`(() => { const node = ${scroller}; return [node.scrollWidth > node.clientWidth, node.offsetHeight - node.clientHeight, node.offsetHeight, node.closest('.bubble').offsetHeight]; })()`);
      const [wide, bar, height, bubble] = await look();
      same([wide, bar], [true, 0]);
      const at = await boxOf(page, scroller);
      await page.move({ x: at.x + 40, y: at.y + 12 });
      await page.until("under the pointer", `${scroller}.matches('[data-hover]')`);
      same(await look(), [true, 8, height, bubble]);
      same((await styleOf(page, scroller, "scrollbar-width"))[0], "auto");
    }],
    ["links of a question have the hand as well, and a diagram of the user's no way to its source", async (page) => {
      const question = { sessionId: "one", id: "q", method: "confirm", createdAt: "2026-12-20T01:00:00Z", title: "Deploy?", prompt: "See [the plan](docs/plan.md) and [web](https://a.com)" };
      await open(page, { ...items(user("```mermaid\ngraph TD\n  A --> B\n```"), { kind: "agent_question", question }), question }, { ...TALL, recording: "waiting" });
      // parity: P01-067
      same(await page.evaluate("[...document.querySelectorAll('.q-bubble a')].map((node) => getComputedStyle(node).cursor)"), ["pointer", "pointer"]);
      // parity: P01-082
      await page.until("the diagram", "document.querySelector('.bubble--user .md-mermaid svg text')");
      same((await styleOf(page, one(".bubble--user .md-mermaid-toggle"), "display"))[0], "none");
    }],
    ["cards have a bold title, labels of 40% at most, and one baseline a line", async (page) => {
      // parity: P01-088
      await reply(page, "| Name | A header that is much too long for a label in a card | C | D |\n|:-:|---:|---|---|\n| First | value one | `code` | [link](https://a.com) |\n| Second | two | | x |");
      await page.until("cards", "document.querySelectorAll('.md-card').length === 2");
      const [first, second] = await boxes(page, ".md-card") as [Awaited<ReturnType<typeof boxOf>>, Awaited<ReturnType<typeof boxOf>>];
      same([second.y - first.bottom, first.width], [6, 336]);
      same(await styleOf(page, one(".md-card"), "border-radius", "padding", "background-color", "box-shadow"), ["7px", "9px", await token(page, "surface2"), `${await token(page, "border-subtle")} 0px 0px 0px 0.8px inset`]);
      same(await styleOf(page, one(".md-card-title"), "font-weight", "color", "font-size"), ["600", await token(page, "text-primary"), "13px"]);
      same(await styleOf(page, one(".md-card-label"), "font-weight", "color", "font-size"), ["500", await token(page, "text-tertiary"), "10.5px"]);
      const [label, value] = [await boxOf(page, one(".md-card-label")), await boxOf(page, one(".md-card-value"))];
      near(label.width, (336 - 18) * 0.4, 0.5, "a long label");
      near(value.x - label.right, 8, 0.5, "beside it");
      const baselines = await page.evaluate("(() => { const line = (node) => { const mark = document.createElement('span'); mark.style.cssText = 'display:inline-block;width:0;height:0'; node.prepend(mark); const { bottom } = mark.getBoundingClientRect(); mark.remove(); return Math.round(bottom * 10) / 10; }; return [...document.querySelectorAll('.md-card-label')].map((node) => line(node) - line(node.nextElementSibling)); })()") as number[];
      nearAll(baselines, Array(6).fill(0) as number[], 0.2, "one baseline");
      // Its alignment marks mean nothing here.
      // parity: P01-091
      same(await page.evaluate("[...document.querySelectorAll('.md-card > *')].every((node) => ['start', 'left'].includes(getComputedStyle(node).textAlign))"), true);
    }],
    ["a grid has a stronger header, half-point lines between its cells, and square corners", async (page) => {
      const table = "| Left | Mid | Right |\n|---|:-:|---:|\n| a | b | c |\n| **d** | `e` [f](https://a.com) | |\n| | | |";
      await reply(page, table);
      const cell = (row: number, column: number): string => `${md()}.querySelector('table').rows[${row}].cells[${column}]`;
      // parity: P01-090
      const [strong, plain] = [await colorOf(page, "color-mix(in srgb, var(--ds-color-surface3) 72%, transparent)"), await colorOf(page, "color-mix(in srgb, var(--ds-color-surface2) 38%, transparent)")];
      same([await styleOf(page, cell(0, 0), "background-color", "font-weight", "color", "padding"), await styleOf(page, `${md()}.querySelector('table')`, "background-color", "border-radius")], [[strong, "600", await token(page, "text-primary"), "6px 8px"], [plain, "0px"]]);
      // One line of text and its padding is more than 28 already.
      const heights = await page.evaluate(`[...${md()}.querySelectorAll('tr')].map((row) => row.getBoundingClientRect().height)`) as number[];
      ok(heights.every((height) => height >= 28 && height < 35), `rows: ${heights}`);
      same(await styleOf(page, cell(1, 0), "height"), await styleOf(page, cell(2, 2), "height"));
      const edges = async (row: number, column: number): Promise<boolean[]> => (await styleOf(page, cell(row, column), "border-top-width", "border-right-width", "border-bottom-width", "border-left-width")).map((width) => parseFloat(width) > 0 && parseFloat(width) <= 1);
      same([await edges(0, 0), await edges(1, 1), await edges(1, 2)], [[false, true, true, false], [false, true, true, false], [false, false, true, false]]);
      const ground = `${md()}.querySelector('.md-table')`;
      same(await styleOf(page, ground, "background-color", "box-shadow", "border-radius"), [await token(page, "surface2"), `${await token(page, "border-subtle")} 0px 0px 0px 0.8px inset`, "0px"]);
      same(await boxOf(page, ground), await boxOf(page, `${md()}.querySelector('table')`));
      const [rule] = await page.evaluate("[...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule.selectorText?.includes('.md-table') && rule.style.borderWidth?.includes('0.5px 0.5px')).map((rule) => rule.style.borderWidth)") as string[];
      same(rule, "0px 0.5px 0.5px 0px");
      // parity: P01-091, P07-215
      const aligned = async (row: number): Promise<string[]> => Promise.all([0, 1, 2].map(async (column) => (await styleOf(page, cell(row, column), "text-align"))[0]!));
      same([await aligned(0), await aligned(1)], [["left", "center", "right"], ["left", "center", "right"]]);
      // parity: P01-092
      near(heights[3]!, heights[1]!, 0.5, "a row of empty cells is as high as one of a line");
      same([(await styleOf(page, `${cell(2, 0)}.querySelector('strong')`, "color", "font-weight")), (await styleOf(page, `${cell(2, 1)}.querySelector('code')`, "color", "font-size")), await styleOf(page, `${cell(2, 1)}.querySelector('a')`, "color"), await styleOf(page, cell(1, 0), "color")],
        [[await token(page, "text-primary"), "600"], [await token(page, "code-text"), "12px"], [await token(page, "link")], [await token(page, "text-body")]]);
      const look = `(() => { const node = ${cell(2, 1)}; const { width, height } = node.getBoundingClientRect(); return [width, height, getComputedStyle(node.querySelector('code')).fontSize]; })()`;
      const before = await page.evaluate(look);
      const at = await boxOf(page, `${cell(2, 1)}.querySelector('code')`);
      await page.click({ x: at.x + 3, y: at.y + 6 }, { clickCount: 1 });
      await page.click({ x: at.x + 3, y: at.y + 6 }, { clickCount: 2 });
      same(await page.evaluate("getSelection().toString().trim()"), "e");
      same(await page.evaluate(look), before);
      await menuOn(page, `${cell(2, 1)}.querySelector('code')`);
      await page.evaluate("document.querySelector('.hud-menu-item').click()");
      same((await copied(page))?.trim(), "e");
      await card(page, 446);
    }],
  ]);
} finally {
  await site.close();
}
