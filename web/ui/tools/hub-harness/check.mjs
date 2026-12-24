#!/usr/bin/env node
/**
 * Works the Hub as a user would, in headless Chrome: `node web/ui/tools/hub-harness/check.mjs [part of a name ...]`.
 * Every file in checks/ brings its own; a package that adds a page adds one.
 */
import { readdirSync } from "node:fs";
import { openHarness, serveHarness } from "../review-harness/browser.mjs";
import { buildHub } from "./build.mjs";

const checks = [];
const folder = new URL("./checks/", import.meta.url);
/** `check(name, query, run, { size, scale })`: opens the scene of `query` and runs. */
const check = (name, query, run, { size = [1020, 760], scale = 1 } = {}) => checks.push({ name, query, run, size, scale });
for (const file of readdirSync(folder).filter((name) => name.endsWith(".mjs")).sort()) (await import(new URL(file, folder))).default(check);

/** Helpers the page runs. */
const IN_PAGE = `
  globalThis.$ = (selector, index = 0) => document.querySelectorAll(selector)[index] ?? null;
  globalThis.box = (selector, index) => { const { x, y, width, height } = $(selector, index).getBoundingClientRect(); return { x, y, width, height, right: x + width, bottom: y + height }; };
  globalThis.css = (selector, property, index) => getComputedStyle($(selector, index)).getPropertyValue(property);
  globalThis.focused = () => document.activeElement.id || document.activeElement.getAttribute("aria-label") || document.activeElement.textContent;
  globalThis.asked = (name) => harness.calls.filter(([call]) => call === name).map(([, ...values]) => values);
  /** The Markdown editor's words, and a selection in them by their positions, made as a pointer would: in the page. */
  globalThis.editor = {
    get node() { return $(".hb-md-editor .cm-content"); },
    get value() { return [...document.querySelectorAll(".hb-md-editor .cm-line")].map((line) => line.textContent).join("\\n"); },
    select(start = 0, end = this.value.length) {
      const at = (offset) => {
        for (const line of document.querySelectorAll(".hb-md-editor .cm-line")) {
          if (offset > line.textContent.length) { offset -= line.textContent.length + 1; continue; }
          const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          while (texts.nextNode()) { if (offset <= texts.currentNode.length) return [texts.currentNode, offset]; offset -= texts.currentNode.length; }
          return [line, 0];
        }
      };
      this.node.focus();
      getSelection().setBaseAndExtent(...at(start), ...at(end));
    },
    /** The words that have a look, as "role role: words". */
    get looks() { return [...document.querySelectorAll(".hb-md-editor [class^=hb-src]")].map((node) => node.className.replaceAll("hb-src-", "") + ": " + node.textContent); },
  };
  /** The row of a settings card by its title. */
  globalThis.row = (title) => [...document.querySelectorAll(".hb-row")].find((node) => node.querySelector(".hb-row-title").firstChild.textContent === title) ?? null;
`;

const wanted = process.argv.slice(2);
const site = await serveHarness(0, buildHub);
const page = await openHarness(site.origin);
/** Presses the control a page expression finds, as a pointer does. */
page.press = async (expression) => {
  const at = await page.evaluate(`(() => { const node = ${expression}; if (!node) return null; node.scrollIntoView({ block: "center" }); const { x, y, width, height } = node.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
  if (!at) throw new Error(`nothing is ${expression}`);
  await page.click(at);
};
/** Chooses a row of the menu that a page expression finds. */
page.pick = async (expression, title) => {
  await page.press(expression);
  await page.press(`[...document.querySelectorAll(".hb-menu-row")].find((node) => node.textContent === ${JSON.stringify(title)})`);
};
page.tab = (back = false) => page.key("Tab", { keyCode: 9, modifiers: back ? 8 : 0 });
let failed = 0;
try {
  for (const { name, query, run, size, scale } of checks) {
    if (wanted.length > 0 && !wanted.some((part) => name.includes(part))) continue;
    try {
      await page.size(...size, scale);
      await page.mouse("mouseMoved", { x: 0, y: 0 });
      await page.open(query);
      await page.evaluate(IN_PAGE);
      await run(page);
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 16).join("\n     ")}\n     ${error.stack?.split("\n").find((line) => line.includes("/checks/")) ?? ""}`);
    }
  }
} finally {
  await page.close();
  await site.close();
}
if (failed > 0) process.exitCode = 1;
console.log(failed === 0 ? "Hub: all checks passed" : `Hub: ${failed} failed`);
