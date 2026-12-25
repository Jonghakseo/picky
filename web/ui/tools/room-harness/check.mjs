#!/usr/bin/env node
/** What the shared conversation room draws and remembers, in headless Chrome. `pnpm --dir web/ui run check:room [part of a name ...]`. */
import assert from "node:assert/strict";
import { openHarness, serveHarness } from "../review-harness/browser.mjs";
import { buildRoom } from "./build.mjs";

const checks = [];
const check = (name, query, run, size = [500, 700]) => checks.push({ name, query, run, size });
const reply = async (page, text) => {
  await page.evaluate(`harness.show({ texts: ["q", ${JSON.stringify(text)}] })`);
  await page.until("the reply is drawn", "document.querySelector('.bubble--agent .md') && !document.querySelector('.md-plain')");
  await page.settle();
};
const WIDE = "| # | Proposal | Effect | Cost |\n|:-:|---|---|:-:|\n| 1 | Measure with `cellSize` | One line per row | Small |\n| 2 | Break **between** words | No broken words | |\n\nafter the table";
const cards = "[...document.querySelectorAll('.md-card')].map((card) => [...card.children].map((node) => node.textContent))";
const inside = "[...document.querySelectorAll('.bubble--agent .md > *')].every((node) => { const [box, own] = [node.closest('.bubble').getBoundingClientRect(), node.getBoundingClientRect()]; return own.right <= box.right + 0.5 && own.bottom <= box.bottom + 0.5; })";

// parity: P01-087, P01-088, P01-089, P01-093
check("a wide table is cards while the bubble is narrow, and a grid once it is not", { markdown: "mac" }, async (page) => {
  await reply(page, WIDE);
  assert.deepEqual(await page.evaluate(cards), [["1. Measure with cellSize", "Effect", "One line per row", "Cost", "Small"], ["2. Break between words", "Effect", "No broken words", "Cost", "\u00a0"]]);
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.md-table-scroll')).display"), "none");
  const [title, label, value] = await page.evaluate("['title', 'label', 'value'].map((part) => { const { x, width } = document.querySelector(`.md-card-${part}`).getBoundingClientRect(); return { x, width }; })");
  assert.ok(title.x === label.x && value.x > label.x + label.width, "the value is beside its label");
  assert.equal(await page.evaluate(inside), true);
  await page.size(900, 700);
  await page.until("the grid is back", "document.querySelectorAll('.md-card').length === 0");
  assert.deepEqual(await page.evaluate("[document.querySelector('.md-table-scroll').hidden, getComputedStyle(document.querySelector('td')).textAlign]"), [false, "center"]);
  await page.size(500, 700);
  await page.until("cards again", "document.querySelectorAll('.md-card').length === 2");
});

// parity: P01-084, P01-085, P01-086, P01-090
check("columns wrap between words before a grid scrolls", { markdown: "mac" }, async (page) => {
  await reply(page, `| Module | Role |\n|---|---|\n| 장기 기억 | ${"명시적으로 저장한 규칙과 결정을 다시 찾는 곳 ".repeat(4)}|`);
  const grid = () => page.evaluate("(() => { const box = document.querySelector('.md-table-scroll'); const [first] = document.querySelectorAll('td'); return { scrolls: box.scrollWidth > box.clientWidth, height: first.getBoundingClientRect().height, lines: document.querySelectorAll('td')[1].getBoundingClientRect().height > 40, cards: document.querySelectorAll('.md-card').length }; })()");
  const wrapped = await grid();
  assert.deepEqual([wrapped.scrolls, wrapped.lines, wrapped.cards], [false, true, 0]);
  await reply(page, `| a | b |\n|---|---|\n| ${"x".repeat(80)} | ${"y".repeat(80)} |`);
  assert.deepEqual([(await grid()).scrolls, (await grid()).cards], [true, 0]);
  await reply(page, "| a | b |\n|---|---|\n| 1 | |");
  const { height } = await grid();
  assert.ok(height >= 28 && height <= 34, `a row of one line is ${height} high`);
});

// parity: P01-061
check("a quote in a reply is the text that was written, with its lines", { markdown: "mac" }, async (page) => {
  await reply(page, "> one\n> two\nthree\nfour");
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('blockquote').length, document.querySelector('.bubble--agent .md').innerText.split('\\n').filter(Boolean)]"), [0, ["> one", "> two", "three", "four"]]);
});

check("without the option the room keeps its lists, quotes and grids, and shows line breaks", {}, async (page) => {
  await reply(page, `1. one\n2. two\n\n> a\n> b\n\nc\nd\n\n${WIDE}`);
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.bubble--agent ol li').length, document.querySelector('blockquote').innerText, document.querySelector('.bubble--agent .md > p').innerText, document.querySelectorAll('.md-card').length]"), [2, "a\nb", "c\nd", 0]);
});

// parity: P24-045
check("the microphone follows what the desktop can do: each reason has its words, nothing is recorded, and a change counts at once", {}, async (page) => {
  await page.evaluate("globalThis.__asked = 0; Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => { globalThis.__asked += 1; return Promise.reject(new Error('denied')); } } })");
  const mic = "[...document.querySelectorAll('.composer .toolbar-icon, .toolbar-icon')].find((node) => /voice|dictat|speech/i.test(node.getAttribute('aria-label') ?? ''))";
  const press = async (dictation) => {
    await page.evaluate(`harness.show({ dictation: ${JSON.stringify(dictation)} })`);
    await page.settle();
    if (!(await page.evaluate(`Boolean(${mic})`))) return "no button";
    await page.evaluate(`${mic}.click()`);
    await page.until("the row", "document.querySelector('.voice-row')");
    await page.settle();
    return page.evaluate("[...document.querySelector('.voice-text').children].map((node) => node.textContent)");
  };
  const told = [];
  for (const reason of ["macPermission", "macService", "macUnavailable", "appClosed"]) told.push(await press({ available: false, reason }));
  const title = "Can't transcribe on your Mac";
  assert.deepEqual(told, [
    [title, "Allow speech recognition for Picky in System Settings on your Mac"], [title, "Check the speech recognition service in Picky settings on your Mac"], [title], [title, "Open Picky on your Mac to use dictation"],
  ]);
  assert.equal(await page.evaluate("globalThis.__asked"), 0);
  await press({ available: true });
  await page.until("now it records", "globalThis.__asked === 1");
});

// parity: P01-113, P01-114
check("the working line says that a reply or a tool call is being written", { markdown: "mac" }, async (page) => {
  const line = async (streaming) => {
    await page.evaluate(`harness.show({ session: { status: "running" }, room: { status: "running" }, streaming: ${JSON.stringify(streaming)} })`);
    await page.settle();
    return page.evaluate("document.querySelector('.presence-text').innerText");
  };
  assert.equal(await line({ writing: false, preparingTool: false }), "Thinking");
  const writing = await line({ writing: true, preparingTool: false });
  assert.ok(!["Thinking", "Working"].includes(writing) && !writing.includes("hud."), writing);
  assert.equal(await line({ writing: true, preparingTool: false }), writing);
  assert.equal(await line({ writing: false, preparingTool: true }), "Preparing next step");
});

check("a conversation that fits the screen counts as read once it is drawn", {}, async (page) => {
  await page.until("it is read", "harness.read.at(-1) === 'm1'");
  await page.evaluate("harness.show({ texts: ['q', 'a', 'more', 'answer'] })");
  await page.until("so is what follows", "harness.read.at(-1) === 'm3'");
});

check("a long one opened above its end is not read until its end was seen", {}, async (page) => {
  await page.until("the first is read", "harness.read.at(-1) === 'm1'");
  await page.evaluate(`harness.show({ room: { id: "two" }, texts: ["q", "a", "more", ${JSON.stringify("line\n\n".repeat(80))}] })`);
  await page.until("it opened at the reply", "document.querySelector('[data-read-anchor]') !== null");
  await page.settle();
  assert.equal(await page.evaluate("harness.read.at(-1)"), "m1");
  await page.evaluate("(() => { const box = document.querySelector('.room-scroll'); box.scrollTop = box.scrollHeight; })()");
  await page.until("its end was seen", "harness.read.at(-1) === 'm3'");
});

const wanted = process.argv.slice(2);
const site = await serveHarness(0, buildRoom);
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
      console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 16).join("\n     ")}`);
      if (process.env.PICKY_HARNESS_SHOTS) (await import("node:fs")).writeFileSync(`${process.env.PICKY_HARNESS_SHOTS}/fail-${failed}.png`, await page.screenshot());
    }
  }
} finally {
  await page.close();
  await site.close();
}
process.exit(failed > 0 ? 1 : 0);
