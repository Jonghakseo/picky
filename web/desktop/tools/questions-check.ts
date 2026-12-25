#!/usr/bin/env tsx
/** The questions of an extension, row by row of the parity ledger. `pnpm --dir web/desktop exec tsx tools/questions-check.ts [name part ...]`. */
import type { PickyExtensionUiRequest } from "@src/protocol";
import { asking, request } from "../src/testing/transcript";
import { answers, change, has, open, press, REFUSED, sent, site, text } from "./card-kit";
import { boxes, boxOf, card, colorOf, draws, one, pixel, styleOf, token } from "./bubble-kit";
import { near, ok, runChecks, same, type Page } from "./checks";

type Question = NonNullable<PickyExtensionUiRequest["questions"]>[number];
const CTRL = 2;
const show = (page: Page, more: Parameters<typeof request>[0], options: Parameters<typeof open>[2] = {}): Promise<void> => open(page, asking(request(more)), { recording: "waiting", ...options });
const form = (questions: Question[], more: object = {}): Parameters<typeof request>[0] => ({ id: "q", method: "askUserQuestion", title: "Retry", questions, ...more });
const buttons = (page: Page): Promise<string[]> => text(page, ".q-foot button, .q-chips button");
const taken = (page: Page): Promise<unknown[]> => sent(page, "session.answer").then((list) => (list as Array<{ value: unknown }>).map(({ value }) => value));
const button = (name: string): string => `[...document.querySelectorAll('.q-foot button, .q-chips button')].find((node) => node.innerText.trim() === ${JSON.stringify(name)})`;
const click = (page: Page, name: string): Promise<void> => page.evaluate(`${button(name)}.click()`);
const digit = (page: Page, number: number, modifiers = 0): Promise<void> => page.key(String(number), { code: `Digit${number}`, keyCode: 48 + number, modifiers });
const enter = (page: Page, modifiers = 0): Promise<void> => page.key("Enter", { keyCode: 13, modifiers });
const picked = (page: Page): Promise<boolean[]> => page.evaluate("[...document.querySelectorAll('.q-opt')].map((node) => node.classList.contains('is-selected'))");
/** The keyboard in the bubble itself, as "Go to question" leaves it. */
const focus = (page: Page): Promise<void> => page.evaluate("document.querySelector('.q-bubble').focus()");
/** The question is closed as the Host does it. */
const close = (page: Page, more: Parameters<typeof request>[0], record: object): Promise<void> => {
  const { messages } = asking(request(more));
  return change(page, { question: null, messages: { ...messages, items: messages!.items.map((item) => (item.id === "ask" ? { ...item, ...record } : item)) } });
};
interface Spoken { role: string; name: string; checked?: unknown }
/** What a screen reader gets of the question, in its order. */
async function spoken(page: Page): Promise<Spoken[]> {
  const { nodes } = await page.send("Accessibility.getFullAXTree") as { nodes: Array<{ ignored?: boolean; role?: { value: string }; name?: { value: string }; properties?: Array<{ name: string; value: { value: unknown } }> }> };
  return nodes.filter(({ ignored }) => !ignored).map(({ role, name, properties }) => ({ role: role?.value ?? "", name: name?.value ?? "", checked: properties?.find((property) => property.name === "checked")?.value.value }));
}
const options = (...labels: string[]): Question["options"] => labels.map((label, index) => ({ value: `v${index + 1}`, label }));
const HOW: Question = { id: "how", type: "radio", label: "How", prompt: "How often?", options: options("Twice", "Never") };
const WHERE: Question = { id: "where", type: "checkbox", label: "Where", prompt: "Where to?", options: options("Slack", "Mail", "Phone") };
const WHY: Question = { id: "why", type: "text", label: "Why", prompt: "Why?", required: false };

try {
  await runChecks("questions", [
    ["a question is a bubble with an accent border that says it needs the user", async (page) => {
      // parity: P01-145
      await show(page, { id: "c", method: "confirm", title: "Deploy?" });
      const bubble = one(".q-bubble");
      same(await text(page, ".q-header"), ["Your input needed"]);
      same(await page.evaluate("document.querySelector('.q-head-icon').dataset.sfSymbol"), "questionmark.circle");
      same(await styleOf(page, one(".q-status"), "color"), [await token(page, "accent-text")]);
      same(await styleOf(page, bubble, "border-top-width", "border-top-color", "background-color", "border-radius"), ["1px", await colorOf(page, "color-mix(in srgb, var(--ds-color-accent) 45%, transparent)"), await token(page, "surface2"), "12px 12px 12px 4px"]);
      // 88% of what the card has between its edges of 12, in steps of 8, and 720 at most.
      for (const [width, expected] of [[446, 368], [646, 544], [1_000, 720]] as const) {
        await card(page, width);
        await page.until(`${expected} on a card of ${width}`, `document.querySelector('.hud-card').offsetWidth === ${width} && ${bubble}.offsetWidth === ${expected}`);
      }
      const vault = { code: "vaultUseApproval", params: { item: "GitHub", target: "api.github.com", route: "http", requesterKind: "pickle", requesterLabel: "x", scopes: ["once"] } };
      await show(page, form([{ id: "scope", type: "radio", options: options("Once") }], { presentation: vault }));
      ok(await draws(page, one(".q-header"), "key.horizontal"), "a key for the Vault");
      same(await text(page, ".q-header"), ["Your input needed"]);
    }],
    ["the only question's prompt is the title when there is none, and nothing is said twice", async (page) => {
      // parity: P01-146
      const said = (): Promise<string[]> => text(page, ".q-title, .q-body, .q-description, .q-prompt");
      await show(page, form([HOW], { title: undefined, description: "Only failures." }));
      same(await said(), ["How often?", "Only failures."]);
      same(await styleOf(page, one(".q-title"), "font-size", "font-weight"), ["13px", "600"]);
      await show(page, form([HOW], { prompt: "Retry" }));
      same(await said(), ["Retry", "How often?"]);
      await show(page, { id: "c", method: "confirm", title: "Deploy?", prompt: "12 changes", description: "To production." });
      same(await said(), ["Deploy?", "12 changes", "To production."]);
      await show(page, form([HOW, WHY], { description: "Only failures." }));
      same(await said(), ["Retry", "Only failures.", "How often?"]);
      await page.click(".q-opt");
      await click(page, "Next");
      await page.until("the second step", "document.querySelector('.q-step').innerText === '2 / 2'");
      same(await said(), ["Retry", "Why?"]);
    }],
    ["what is asked and offered has bold and code, and no block marks", async (page) => {
      // parity: P01-147
      const marked = (words: string): string => `## **${words}** \`x.ts\``;
      const question: Question = { id: "a", type: "radio", prompt: marked("Prompt"), options: [{ value: "1", label: marked("Label"), description: marked("More") }] };
      const more = form([question, WHY], { title: marked("Title"), prompt: "> quoted", description: "```\nfenced\n```" });
      await show(page, more);
      const drawn = (selector: string): Promise<unknown> => page.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return [node.innerText.trim(), node.querySelector('strong')?.innerText, node.querySelector('code')?.innerText]; })()`);
      await page.until("Markdown", has(".q-title strong"));
      const parts = { ".q-title": "Title", ".q-prompt": "Prompt", ".q-opt-label": "Label", ".q-opt-desc": "More" };
      for (const [selector, words] of Object.entries(parts)) same(await drawn(selector), [`${words} x.ts`, words, "x.ts"]);
      same([await text(page, ".q-body"), await text(page, ".q-description")], [["quoted"], ["fenced"]]);
      same(await page.evaluate("document.querySelectorAll('.q-bubble :is(h1, h2, blockquote, pre)').length"), 0);
      // One line whatever it begins with, and nothing in it can be pressed by itself.
      const odd = ["- none", "[A]: yes", "1. x", "---", "+ y", "See https://example.com/a or [docs](docs/a.md)"];
      const flat = [...odd.slice(0, 5), "See https://example.com/a or docs"];
      const nested = "[...document.querySelectorAll('.q-opt')].flatMap((node) => [...node.querySelectorAll('a, button, [role=link], [tabindex], ul, ol, hr')]).length";
      await show(page, form([{ id: "a", type: "checkbox", prompt: "- one\n- two", options: odd.map((label, index) => ({ value: `${index}`, label, description: label })) }]));
      await page.until("Markdown", "document.querySelector('.q-opt-label .md > p:not(.md-plain)')");
      same([await text(page, ".q-opt:not(.is-other) .q-opt-label"), await text(page, ".q-opt-desc"), await page.evaluate(nested), await text(page, ".q-prompt")], [flat, flat, 0, ["- one - two"]]);
      await show(page, { id: "s", method: "select", title: "- Which?", options: odd });
      await page.until("Markdown", "document.querySelector('.q-opt-label .md > p:not(.md-plain)')");
      same([await text(page, ".q-opt-label"), await page.evaluate(nested), await text(page, ".q-title")], [flat, 0, ["- Which?"]]);
      const at = await page.evaluate("(() => { const range = document.createRange(); const words = [...document.querySelectorAll('.q-opt-label')].at(-1).querySelectorAll('span')[0]; range.selectNodeContents(words); const { x, y, width, height } = range.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()") as { x: number; y: number };
      await page.evaluate("(() => { __picky.shell.openExternal = (url) => (globalThis.__opened ??= []).push(url); })()");
      await page.click(at);
      same([await taken(page), await page.evaluate("globalThis.__opened ?? null")], [[odd.at(-1)], null]);
      // The answered form says it in the same way.
      await show(page, more);
      await close(page, more, { answerValues: { a: "1", why: "so" } });
      await page.until("locked", has(".q-bubble.is-answered"));
      await press(page, ".q-chip");
      await page.until("the first question", has(".q-opt.is-locked"));
      for (const [selector, words] of Object.entries(parts)) same(await drawn(selector), [`${words} x.ts`, words, "x.ts"]);
      // And so does a question that was skipped.
      await show(page, { id: "c", method: "confirm", title: marked("Title"), prompt: marked("Prompt"), description: marked("More") });
      await close(page, { id: "c", method: "confirm", title: marked("Title"), prompt: marked("Prompt"), description: marked("More") }, { cancelledAt: "2026-05-04T00:02:00Z" });
      await page.until("closed", has(".q-bubble.is-skipped"));
      await press(page, ".q-collapse");
      await page.until("open", has(".q-closed-body strong"));
      same(await text(page, ".q-closed-body > *"), ["Title x.ts", "Prompt x.ts", "More x.ts"]);
    }],
    ["a yes or no has Cancel and Allow, and Allow answers true", async (page) => {
      // parity: P01-148
      await show(page, { id: "c", method: "confirm", title: "Deploy?" });
      same(await buttons(page), ["Cancel", "Allow"]);
      await page.click(".q-btn.is-primary");
      same(await sent(page, "session.answer"), [{ sessionId: "one", requestId: "c", value: true }]);
    }],
    ["a few short options are buttons in a row, and a click answers", async (page) => {
      // parity: P01-149
      // Three, eight characters, eighteen in total: the most that fits.
      const most = ["12345678", "12345", "12345"];
      await show(page, { id: "s", method: "select", title: "Which?", options: most });
      same(await buttons(page), [...most, "Skip"]);
      const row = await boxes(page, ".q-chips button");
      ok(row.every(({ y, height }) => Math.abs(y + height / 2 - row[0]!.y - row[0]!.height / 2) < 1), "on one line");
      ok(row.every(({ x }, index) => index === 0 || x > row[index - 1]!.right), "side by side");
      await click(page, "12345678");
      same(await taken(page), ["12345678"]);
      for (const more of [[...most.slice(0, 2), "123456"], ["123456789"], ["1", "2", "3", "4"]]) {
        await show(page, { id: "s", method: "select", title: "Which?", options: more });
        same(await page.evaluate("[document.querySelectorAll('.q-chips').length, document.querySelectorAll('.q-opt').length]"), [0, more.length]);
      }
      // A number picks here as well.
      await show(page, { id: "s", method: "select", title: "Which?", options: ["A", "B"] });
      await focus(page);
      await digit(page, 2);
      same(await taken(page), ["B"]);
    }],
    ["more or longer options are rows with their numbers, and a click answers", async (page) => {
      // parity: P01-150
      const names = Array.from({ length: 10 }, (_, index) => `Option number ${index + 1}`);
      await show(page, { id: "s", method: "select", title: "Which?", options: names }, { height: 1_400 });
      const rows = await boxes(page, ".q-opt");
      ok(rows.every(({ x, y, width }, index) => x === rows[0]!.x && width === rows[0]!.width && (index === 0 || y > rows[index - 1]!.bottom)), "one under the other");
      // The number of the row, which a reader does not hear.
      same(await page.evaluate("[...document.querySelectorAll('.q-opt')].map((node) => getComputedStyle(node, '::after').content)"), [...Array(9).fill('counter(option) / ""'), "none"]);
      same(await page.evaluate("[getComputedStyle(document.querySelector('.q-opts')).counterReset, getComputedStyle(document.querySelector('.q-opt')).counterIncrement]"), ["option 0", "option 1"]);
      same(await buttons(page), ["Skip"]);
      await page.click(".q-opt:nth-child(3)");
      same(await taken(page), ["Option number 3"]);
    }],
    ["words are typed in a field, and only words can be sent", async (page) => {
      // parity: P01-151
      for (const method of ["input", "editor"] as const) {
        await show(page, { id: "i", method, title: "Name?" });
        same([await buttons(page), await page.evaluate("document.querySelector('.q-field').tagName")], [["Skip", "Submit"], "INPUT"]);
        const isOff = (): Promise<boolean> => page.evaluate("document.querySelector('.q-btn.is-primary').disabled");
        await page.click(".q-field");
        await page.type("   ");
        same(await isOff(), true);
        await enter(page);
        same(await taken(page), []);
        await page.type("key ");
        same(await isOff(), false);
        await enter(page);
        same(await taken(page), ["key"]);
      }
    }],
    ["a question this build cannot draw can still be closed", async (page) => {
      // parity: P01-152
      await show(page, { id: "odd", method: "setWidget", title: "?" });
      same(await buttons(page), ["Dismiss"]);
      await click(page, "Dismiss");
      same(await sent(page, "session.answer"), [{ sessionId: "one", requestId: "odd", value: { cancelled: true } }]);
    }],
    ["one question of a form is all there at once, in the shape of its answer", async (page) => {
      // parity: P01-153
      const shape = (): Promise<string[]> => styleOf(page, one(".q-ind"), "width", "height", "border-radius");
      await show(page, form([HOW]));
      same([await page.evaluate("document.querySelectorAll('.q-step, .q-progress, .q-prev').length"), await text(page, ".q-prompt"), await buttons(page)], [0, ["How often?"], ["Skip", "Submit"]]);
      same(await shape(), ["14px", "14px", "50%"]);
      same(await page.evaluate("document.querySelector('.q-hint')"), null);
      await page.click(".q-opt:nth-child(2)");
      await page.click(".q-opt:nth-child(1)");
      same(await picked(page), [true, false, false]);
      await show(page, form([WHERE]));
      same([await shape(), await text(page, ".q-hint")], [["14px", "14px", "4px"], ["Choose any"]]);
      await page.click(".q-opt:nth-child(1)");
      await page.click(".q-opt:nth-child(3)");
      same(await picked(page), [true, false, true, false]);
      await show(page, form([{ ...WHY, required: true, placeholder: "Because…" }]));
      same([await text(page, ".q-hint"), await styleOf(page, one(".q-hint"), "color"), await page.evaluate("document.querySelector('.q-field').placeholder")], [["Required"], [await token(page, "destructive-text")], "Because…"]);
      await show(page, form([WHY]));
      same(await page.evaluate("document.querySelector('.q-hint')"), null);
    }],
    ["several questions come one at a time, with a bar and the way back", async (page) => {
      await show(page, form([HOW, { ...WHERE, required: false }, WHY]));
      const bar = async (): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.q-progress span')].map((node) => getComputedStyle(node).backgroundColor)");
      const [done, now, rest] = [await token(page, "accent"), await colorOf(page, "color-mix(in srgb, var(--ds-color-accent) 45%, transparent)"), await token(page, "border-subtle")];
      const at = (step: number): Promise<void> => page.until(`step ${step}`, `document.querySelector('.q-step').innerText === '${step} / 3'`);
      // parity: P01-154
      same([await text(page, ".q-step"), await text(page, ".q-prompt"), await bar(), await buttons(page)], [["1 / 3"], ["How often?"], [now, rest, rest], ["Next"]]);
      same((await boxes(page, ".q-progress span")).map(({ height }) => height), [3, 3, 3]);
      // parity: P01-156
      same([await text(page, ".q-foot-hint"), await styleOf(page, one(".q-foot-hint"), "color"), await page.evaluate("document.querySelector('.q-btn.is-primary').disabled")], [["Fill in the required fields"], [await token(page, "destructive-text")], true]);
      await page.click(".q-opt");
      same(await page.evaluate("[document.querySelector('.q-foot-hint'), document.querySelector('.q-btn.is-primary').disabled]"), [null, false]);
      // parity: P01-154
      await click(page, "Next");
      await at(2);
      same([await bar(), await buttons(page)], [[done, now, rest], ["Previous", "Next"]]);
      await click(page, "Previous");
      await at(1);
      same(await picked(page), [true, false, false]);
      await click(page, "Next");
      await at(2);
      // parity: P01-155
      const chips = (): Promise<string[]> => text(page, ".q-chip");
      same(await chips(), ["How Twice"]);
      await click(page, "Next");
      await at(3);
      same(await chips(), ["How Twice", "Where —"]);
      await page.click(".q-chip:nth-child(2)");
      await at(2);
      for (const row of [1, 2, 3]) await page.click(`.q-opt:nth-child(${row})`);
      await click(page, "Next");
      await at(3);
      same(await chips(), ["How Twice", "Where Slack +2"]);
      same(await styleOf(page, one(".q-chip"), "border-radius", "padding", "background-color"), ["8px", "2px 8px", await token(page, "surface1")]);
      // parity: P01-154
      same([await bar(), await buttons(page)], [[done, done, now], ["Previous", "Submit"]]);
      await click(page, "Submit");
      same(await taken(page), [{ value: { how: "v1", where: ["v1", "v2", "v3"], why: "" } }]);
    }],
    ["the answers given so far wrap over as many lines as they need", async (page) => {
      // parity: P01-155
      const long = (id: string): Question => ({ ...HOW, id, label: `A longer name ${id}`, options: options("A longer answer") });
      await show(page, form([...["a", "b", "c", "d"].map(long), WHY]));
      for (let step = 2; step <= 5; step += 1) {
        await page.click(".q-opt");
        await click(page, "Next");
        await page.until(`step ${step}`, `document.querySelector('.q-step').innerText === '${step} / 5'`);
      }
      const [chips, bubble] = [await boxes(page, ".q-chip"), await boxOf(page, one(".q-bubble"))];
      ok(new Set(chips.map(({ y }) => y)).size > 1 && chips.length === 4, "more than one line");
      ok(chips.every(({ right }) => right <= bubble.right - 12), "inside the bubble");
    }],
    ["the user's own words open in their row, and go when it is let go", async (page) => {
      // parity: P01-157
      await show(page, form([WHERE]));
      await page.click(".q-opt.is-other");
      await page.until("the field has the keyboard", "document.activeElement?.matches('.q-other-field')");
      const [row, field] = [await boxOf(page, one(".q-other")), await boxOf(page, one(".q-other-field"))];
      ok(field.y > row.y && field.bottom < row.bottom && field.x > row.x && field.right < row.right, "inside the row");
      await page.type("Pager");
      await page.click(".q-opt.is-other");
      await page.until("no field", "document.querySelector('.q-other-field') === null");
      await page.click(".q-opt.is-other");
      await page.until("an empty one", "document.activeElement?.matches('.q-other-field') && document.activeElement.value === ''");
      await page.type("Fax");
      await enter(page);
      same(await taken(page), [{ value: { where: ["Fax"] } }]);
      await show(page, form([HOW, WHY]));
      await page.click(".q-opt.is-other");
      await page.until("the field has the keyboard", "document.activeElement?.matches('.q-other-field')");
      await page.type("Once");
      await enter(page);
      await page.until("Return goes on", "document.querySelector('.q-step').innerText === '2 / 2'");
      same(await text(page, ".q-chip"), ["How Once"]);
    }],
    ["an option is pressed anywhere in its box, which shows that it can be and that it is picked", async (page) => {
      // parity: P01-158
      await show(page, form([WHERE]));
      const look = (index: number): Promise<string[]> => styleOf(page, one(".q-opt", index), "background-color", "box-shadow");
      await page.move({ x: 5, y: 5 });
      same(await look(0), [await token(page, "surface1"), `${await token(page, "border-subtle")} 0px 0px 0px 0.5px inset`]);
      const box = await boxOf(page, one(".q-opt"));
      const corner = { x: box.right - 3, y: box.bottom - 3 };
      // What is drawn: the Mac adds 0.06 to every channel, which shows on the dark row too.
      const spot = { x: Math.round(box.right - 60), y: Math.round(box.y + box.height / 2) };
      for (const theme of ["dark", "light"]) {
        await page.evaluate(`(() => { document.documentElement.dataset.theme = "${theme}"; })()`);
        await page.move({ x: 5, y: 5 });
        await page.until("at rest", `getComputedStyle(${one(".q-opt")}).filter === 'none'`);
        const rest = await pixel(page, spot);
        await page.move(corner);
        await page.until("under the pointer", `getComputedStyle(${one(".q-opt")}).filter !== 'none' && document.getAnimations().every((animation) => animation.playState === 'finished' || animation.effect.getTiming().iterations === Infinity)`);
        const lit = await pixel(page, spot);
        lit.forEach((channel, index) => near(channel, Math.min(255, rest[index]! + 0.06 * 255), 1.5, `${theme}: ${rest} to ${lit}`));
      }
      same(await styleOf(page, one(".q-opt", 1), "filter"), ["none"]);
      await page.click(corner);
      same(await picked(page), [true, false, false, false]);
      const chosen = [await token(page, "accent-subtle"), `${await colorOf(page, "color-mix(in srgb, var(--ds-color-accent) 70%, transparent)")} 0px 0px 0px 1px inset`];
      same(await look(0), chosen);
      const after = await boxOf(page, one(".q-opt"));
      same([after.width, after.height], [box.width, box.height]);
      await page.click(".q-opt.is-other");
      await page.until("its box", has(".q-other.is-selected"));
      same(await styleOf(page, one(".q-other"), "background-color", "box-shadow"), chosen);
    }],
    ["a number picks its option while the question has the keyboard, and is a letter anywhere else", async (page) => {
      // parity: P01-159
      await show(page, form([HOW]));
      await page.click(".composer-editor");
      await page.key("2", { code: "Digit2", keyCode: 50, text: "2" });
      same([await picked(page), await page.evaluate("document.querySelector('.composer-editor').value")], [[false, false, false], "2"]);
      await focus(page);
      // Ctrl, Alt and the Windows key: each is somebody else's key.
      for (const modifiers of [CTRL, 1, 4]) {
        await digit(page, 2, modifiers);
        if (!(await page.evaluate("document.querySelector('.q-bubble') !== null"))) throw new Error("the card is gone");
        same(await picked(page), [false, false, false]);
      }
      await digit(page, 2);
      await page.until("the second", `${one(".q-opt", 1)}.classList.contains('is-selected')`);
      await digit(page, 4);
      same(await picked(page), [false, true, false]);
      await digit(page, 3);
      await page.until("the user's own words", "document.activeElement?.matches('.q-other-field')");
      await page.key("1", { code: "Digit1", keyCode: 49, text: "1" });
      same([await picked(page), await page.evaluate("document.activeElement.value")], [[false, false, true], "1"]);
    }],
    ["Return goes on or sends, and says so while the question has the keyboard", async (page) => {
      // parity: P01-160
      await show(page, form([HOW, WHY]));
      const hint = "[...document.querySelectorAll('.q-return')].filter((node) => node.checkVisibility()).map((node) => node.innerText)";
      const step = "document.querySelector('.q-step').innerText";
      await focus(page);
      await enter(page);
      same([await page.evaluate(step), await page.evaluate(hint)], ["1 / 2", []]);
      await digit(page, 1);
      await page.until("what Return does", `${hint}.join() === '↩ Next'`);
      same(await styleOf(page, one(".q-return"), "color", "font-size"), [await token(page, "text-tertiary"), "10.5px"]);
      ok((await boxOf(page, one(".q-return"))).x < (await boxOf(page, one(".q-foot"))).x + 1, "at the start of the line");
      for (const modifiers of [1, CTRL, 4, 8]) await enter(page, modifiers);
      same(await page.evaluate(step), "1 / 2");
      await page.click(".composer-editor");
      same(await page.evaluate(hint), []);
      await focus(page);
      await enter(page);
      await page.until("the next one", `${step} === '2 / 2'`);
      await focus(page);
      await page.until("what Return does", `${hint}.join() === '↩ Submit'`);
      await page.evaluate(`${button("Previous")}.focus()`);
      same(await page.evaluate(hint), []);
      await focus(page);
      await enter(page);
      same(await taken(page), [{ value: { how: "v1", why: "" } }]);
      await show(page, { id: "c", method: "confirm", title: "Deploy?" });
      await focus(page);
      same(await page.evaluate(hint), ["↩ Allow"]);
      await enter(page);
      same(await taken(page), [true]);
    }],
    ["a question is locked from the click until it closes", async (page) => {
      // parity: P01-162
      await show(page, form([HOW]));
      await answers(page, { "session.answer": "() => new Promise((resolve) => { globalThis.__answer = resolve; })" });
      await page.click(".q-opt");
      await click(page, "Submit");
      await page.until("on its way", has(".q-spinner"));
      const strength = (selector: string): Promise<number> => page.evaluate(`(() => { let all = 1; for (let node = document.querySelector(${JSON.stringify(selector)}); node; node = node.parentElement) all *= +getComputedStyle(node).opacity; return Math.round(all * 100) / 100; })()`);
      const locked = "[...document.querySelectorAll('.q-bubble button')].every((node) => node.disabled)";
      same([await strength(".q-opt"), await strength(".q-btn.is-primary"), await strength(".q-title"), await page.evaluate(locked)], [0.55, 0.55, 1, true]);
      ok((await boxOf(page, one(".q-spinner"))).x < (await boxOf(page, `${one(".q-btn.is-primary")}.lastElementChild`)).x, "the spinner before the word");
      await page.evaluate("globalThis.__answer({ ok: true, value: null })");
      await page.until("taken", "document.querySelector('.q-spinner') === null");
      same([await strength(".q-opt"), await page.evaluate(locked)], [0.55, true]);
      await click(page, "Submit");
      await focus(page);
      await enter(page);
      same((await taken(page)).length, 1);
    }],
    ["an answer that did not arrive is sent again as it was", async (page) => {
      // parity: P01-163
      await show(page, form([HOW]), { table: { "session.answer": REFUSED } });
      await page.click(".q-opt");
      await click(page, "Submit");
      await page.until("it says so", has(".q-failed"));
      ok((await boxOf(page, one(".q-failed"))).y < (await boxOf(page, one(".q-foot"))).bottom && (await boxOf(page, one(".q-failed"))).right <= (await boxOf(page, one(".q-foot .q-btn"))).x, "in the line of the buttons");
      same([await text(page, ".q-failed-text"), await styleOf(page, one(".q-failed-text"), "color"), await text(page, ".q-link")], [["Could not send your answer."], [await token(page, "destructive-text")], ["Retry"]]);
      same(await page.evaluate("[...document.querySelectorAll('.q-bubble button')].some((node) => node.disabled)"), false);
      await press(page, ".q-link");
      await page.until("a second time", "__picky.source.sent.filter(({ name }) => name === 'session.answer').length === 2");
      await page.until("it says so again", has(".q-failed"));
      await click(page, "Skip");
      await page.until("a third time", "__picky.source.sent.filter(({ name }) => name === 'session.answer').length === 3");
      await page.until("it says so again", has(".q-failed"));
      await answers(page, {});
      await press(page, ".q-link");
      await page.until("a fourth time", "__picky.source.sent.filter(({ name }) => name === 'session.answer').length === 4");
      const answer = { value: { how: "v1" } };
      same(await taken(page), [answer, answer, { cancelled: true }, { cancelled: true }]);
      await page.until("nothing failed", "document.querySelector('.q-failed') === null");
    }],
    ["Skip and Cancel close a question as skipped", async (page) => {
      // parity: P01-164
      const kinds: Array<[Parameters<typeof request>[0], string]> = [[{ id: "a", method: "confirm", title: "Deploy?" }, "Cancel"], [{ id: "b", method: "input", title: "Name?" }, "Skip"], [form([HOW]), "Skip"]];
      for (const [more, name] of kinds) {
        await show(page, more);
        await click(page, name);
        same(await taken(page), [{ cancelled: true }]);
        await close(page, more, { cancelledAt: "2026-05-04T00:02:00Z" });
        await page.until("closed", has(".q-bubble.is-skipped"));
        same(await text(page, ".q-collapse"), [`Skipped · ${more.title}`]);
        same([await page.evaluate("document.querySelector('.q-head-icon').dataset.sfSymbol"), await styleOf(page, one(".q-head-icon"), "color")], ["minus.circle", [await token(page, "text-tertiary")]]);
      }
    }],
    ["what was picked and typed is there again after another Pickle, and not in a new page", async (page) => {
      // parity: P01-165
      await show(page, form([HOW, WHY]));
      await page.click(".q-opt:nth-child(2)");
      await click(page, "Next");
      await page.until("the second step", has(".q-field"));
      await page.click(".q-field");
      await page.type("because");
      const other = await page.evaluate("[...document.querySelectorAll('[data-row]')].map((node) => node.dataset.row).find((id) => id !== 'one')") as string | undefined;
      await (other === undefined ? press(page, ".hud-card-close") : page.click(`[data-row="${other}"]`));
      await page.until("away", "document.querySelector('[data-card=one]') === null");
      await page.click('[data-row="one"]');
      await page.until("back", "document.querySelector('[data-card=one]:not(.is-opening) .q-bubble')");
      same([await text(page, ".q-step"), await text(page, ".q-chip"), await page.evaluate("document.querySelector('.q-field').value")], [["2 / 2"], ["How Never"], "because"]);
      await show(page, form([HOW, WHY]));
      same([await text(page, ".q-step"), await picked(page)], [["1 / 2"], [false, false, false]]);
    }],
    ["what the agent suggests is picked once", async (page) => {
      // parity: P01-166
      const suggested = form([{ ...WHERE, default: ["v2"] }]);
      await show(page, suggested);
      same(await picked(page), [false, true, false, false]);
      await page.click(".q-opt:nth-child(2)");
      same(await picked(page), [false, false, false, false]);
      await press(page, ".hud-card-close");
      await page.until("away", "document.querySelector('[data-card]') === null");
      await page.click('[data-row="one"]');
      await page.until("back", "document.querySelector('[data-card=one]:not(.is-opening) .q-bubble')");
      same(await picked(page), [false, false, false, false]);
    }],
    ["an answered form stays and shows what was chosen, and nothing in it can be changed", async (page) => {
      // parity: P01-167
      const more = form([HOW, WHERE, WHY]);
      await show(page, more);
      await close(page, more, { answerRows: [{ label: "How", value: "Never" }], answerValues: { how: "v2", where: ["v1", "Fax"] } });
      await page.until("answered", has(".q-bubble.is-answered"));
      same([await text(page, ".q-collapse"), await text(page, ".q-title"), await text(page, ".q-chip")], [["Answered"], ["Retry"], ["How Never", "Where Slack +1", "Why —"]]);
      const accent = await token(page, "accent");
      same(await page.evaluate("[...document.querySelectorAll('.q-progress span')].map((node) => getComputedStyle(node).backgroundColor)"), [accent, accent, accent]);
      same([await text(page, ".q-prompt"), await text(page, ".q-locked-text")], [["Why?"], ["—"]]);
      await page.click(".q-chip:nth-child(1)");
      await page.until("the first question", has(".q-opt.is-locked"));
      const rows = (): Promise<unknown> => page.evaluate("[...document.querySelectorAll('.q-opt')].map((node) => [node.innerText.replace(/\\s+/g, ' ').trim(), node.classList.contains('is-selected'), getComputedStyle(node).opacity])");
      const first = [["Twice", false, "0.5"], ["Never", true, "1"]];
      same(await rows(), first);
      await page.click(".q-opt");
      await focus(page);
      await digit(page, 1);
      same([await rows(), await page.evaluate("document.querySelectorAll('.q-bubble :is(input, .q-btn)').length"), await taken(page)], [first, 0, []]);
      await page.click(".q-chip:nth-child(2)");
      await page.until("the second", "document.querySelectorAll('.q-opt').length === 4");
      same(await rows(), [["Slack", true, "1"], ["Mail", false, "0.5"], ["Phone", false, "0.5"], ["Fax Type your own", true, "1"]]);
      same(await styleOf(page, one(".q-chip", 1), "background-color"), [await token(page, "accent-subtle")]);
    }],
    ["any other question folds to one line once it is closed, and a click shows what was asked", async (page) => {
      // parity: P01-168
      const more = { id: "c", method: "confirm", title: "Deploy?", prompt: "12 changes" } as const;
      await show(page, more);
      const open = (await boxOf(page, one(".q-bubble"))).height;
      const run = "document.querySelector('.q-bubble').getAnimations().find((animation) => animation.effect.getKeyframes()[0].height)";
      const timing = `(() => { const running = ${run}; if (!running) return null; const { duration, easing } = running.effect.getTiming(); const [from] = running.effect.getKeyframes(); const height = parseFloat(from.height); running.finish(); return { duration, easing, height }; })()`;
      await close(page, more, { answerRows: [{ label: "", value: "Allow" }] });
      await page.until("it folds", run);
      const folding = await page.evaluate(timing) as { duration: number; easing: string; height: number };
      same([folding.duration, folding.easing], [180, "ease-in-out"]);
      near(folding.height, open, 1, "from the height it had");
      same(await text(page, ".q-collapse"), ["Answered · Allow"]);
      same([await page.evaluate("document.querySelector('.q-answers, .q-closed-body')"), await styleOf(page, one(".q-bubble"), "background-color")], [null, [await colorOf(page, "color-mix(in srgb, var(--ds-color-surface2) 55%, transparent)")]]);
      await page.evaluate("document.querySelector('.q-collapse').click()");
      await page.until("it opens", run);
      same((await page.evaluate(timing) as { duration: number }).duration, 180);
      same([await text(page, ".q-collapse"), await text(page, ".q-answers")], [["Answered · Deploy?"], ["Allow"]]);
      const rows = { id: "s", method: "select", title: "Which?", options: ["A", "B"] } as const;
      await show(page, { ...rows, options: ["A", "B"] });
      await close(page, { ...rows, options: ["A", "B"] }, { answerRows: [{ label: "Model", value: "A" }, { label: "Level", value: "high" }] });
      await page.until("folded", has(".q-bubble.is-closed"));
      same(await text(page, ".q-collapse"), ["Answered · A · high"]);
      await page.click(".q-collapse");
      await page.until("rows", has(".q-answers"));
      same([await text(page, ".q-answers dt"), await text(page, ".q-answers dd")], [["Model", "Level"], ["A", "high"]]);
    }],
    ["the Vault is answered with Deny or Allow, before the time is over", async (page) => {
      // parity: P01-169
      const ask = (scopes: string[], timeoutSeconds?: number): Promise<void> => show(page, form([{ id: "scope", type: "radio", options: options("Once") }], { createdAt: new Date().toISOString(), presentation: { code: "vaultUseApproval", params: { item: "GitHub", target: "api.github.com", route: "http", requesterKind: "pickle", requesterLabel: "x", scopes, ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }) } } }));
      await ask(["once", "session"], 90);
      same([await buttons(page), await page.evaluate("document.querySelectorAll('.q-opt').length")], [["Deny", "Allow"], 2]);
      const left = "Number(/^Denies in (\\d+) seconds without an answer$/.exec(document.querySelector('.va-deadline').innerText.trim())?.[1])";
      const first = await page.evaluate(left) as number;
      ok(first > 60 && first <= 90, `${first} seconds are left`);
      await page.until("a second later", `${left} === ${first - 1}`);
      await focus(page);
      ok((await text(page, ".q-return")).includes("↩ Allow"), "what Return does");
      const foot = await boxes(page, ".q-foot > *");
      ok(foot.every(({ x, right }, index) => right <= foot.at(-1)!.right && (index === 0 || x >= foot[index - 1]!.right)), "on one line");
      await ask(["once"]);
      same(await page.evaluate("[document.querySelectorAll('.q-opt').length, document.querySelector('.va-deadline')]"), [0, null]);
      await click(page, "Deny");
      same(await taken(page), [{ cancelled: true }]);
      // parity: P01-163
      for (const name of ["Deny", "Allow"]) {
        await ask(["once"], 90);
        await answers(page, { "session.answer": REFUSED });
        await click(page, name);
        await page.until("it says so", has(".q-foot .q-failed"));
        same([await text(page, ".q-failed"), await page.evaluate("document.querySelector('.va-deadline')")], [["Could not send your answer. Retry"], null]);
        await press(page, ".q-link");
        await page.until("a second time", "__picky.source.sent.filter(({ name }) => name === 'session.answer').length === 2");
        const [first, second] = await taken(page);
        same([second, first], [first, name === "Deny" ? { cancelled: true } : { value: { scope: "once" } }]);
      }
    }],
    ["a reader hears where it is, what is offered and what is picked, and no keys", async (page) => {
      // parity: P01-170
      await show(page, form([HOW, { ...HOW, id: "b", options: options("**Bold** one", "Two") }, WHY]));
      await page.click(".q-opt");
      await click(page, "Next");
      await page.until("the second step", "document.querySelector('.q-step').innerText === '2 / 3'");
      await page.click(".q-opt");
      await page.until("Markdown", has(".q-opt-label strong"));
      const heard = await spoken(page);
      same(heard.filter(({ role }) => role === "radio").map(({ name, checked }) => [name, checked]), [["Bold one", "true"], ["Two", "false"], ["Type your own", "false"]]);
      // Said as one word in place of the "2 / 3" on the screen.
      same(heard.filter(({ name }) => name === "Question 2 of 3").map(({ role }) => role), ["image"]);
      same(heard.filter(({ name }) => /↩|^[1-9]$/.test(name)), []);
    }],
  ]);
} finally {
  await site.close();
}
