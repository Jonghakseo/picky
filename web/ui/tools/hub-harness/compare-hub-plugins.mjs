#!/usr/bin/env node
/**
 * Draws the Plugins, Integrations and Memory pages in every scene of the Mac's render gallery and measures how far apart the two are.
 * These pages have no rows that only a Mac has, so nothing is looked for: the same point of both pictures is compared.
 *
 *   node web/ui/tools/hub-harness/compare-hub-plugins.mjs --refs DIR --out DIR [name-part ...]
 *
 * `--refs` is the whole gallery folder. `score`, `far` and `layout` mean what they do in compare.mjs. The page is measured from its
 * left edge to the end of what it draws. In the `hub-` and `plugins-bundled-` pictures some copy is a raw catalog key.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHarness, serveHarness } from "../review-harness/browser.mjs";
import { buildHub } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" } }, allowPositionals: true });
if (!values.refs || !values.out) throw new Error("--refs <the gallery folder> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];
const SIDEBAR = 190;

function plan(name) {
  const theme = name.includes("light") ? "light" : "dark";
  let match = /^hub-(plugins|integrations|memory|pluginDetail)-(?:wide|narrow)-(?:dark|light)$/.exec(name);
  if (match) return { query: { page: match[1] === "pluginDetail" ? "plugins" : match[1], theme, lang: "en" }, ...(match[1] === "pluginDetail" ? { open: "host.pluginsModel" } : {}) };
  match = /^(plugins|integrations|memory)-(?:1020|760)-(100|130)$/.exec(name);
  if (match) return { query: { page: match[1], theme, lang: "ko", scale: String(Number(match[2]) / 100) } };
  match = /^plugins-bundled-(?:1020|760)-(?:dark|light)-(100|130)$/.exec(name);
  if (match) return { query: { page: "plugins", state: "bundled", theme, lang: "en", scale: String(Number(match[1]) / 100) } };
  match = /^(recommend|ready)-(?:dark|light)-(?:1020|760)-(100|130)$/.exec(name);
  return match && { query: { page: "plugins", state: match[1], theme, lang: "ko", scale: String(Number(match[2]) / 100) } };
}

/** Runs in the page. */
const compareInPage = async (reference, picture, area) => {
  const load = async (base64, blur) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.filter = blur ? `blur(${blur}px)` : "none";
    context.drawImage(bitmap, 0, 0);
    return { canvas, data: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
  };
  const [x0, y0, x1, y1] = area.map((value) => Math.round(value * 2));
  const measure = (one, other, difference) => {
    let [total, far, count] = [0, 0, 0];
    for (let y = y0; y < Math.min(y1, one.height); y += 1) for (let x = x0; x < Math.min(x1, one.width); x += 1) {
      const i = (y * one.width + x) * 4;
      const apart = (Math.abs(one.data[i] - other.data[i]) + Math.abs(one.data[i + 1] - other.data[i + 1]) + Math.abs(one.data[i + 2] - other.data[i + 2])) / 3;
      total += apart;
      if (apart > 64) far += 1;
      count += 1;
      const cut = 255 - Math.min(255, apart * 2);
      difference?.data.set([255, cut, cut, 255], i);
    }
    return { score: total / count / 2.55, far: (far / count) * 100 };
  };
  const [a, b] = [await load(reference), await load(picture)];
  const difference = new ImageData(b.width, b.height);
  difference.data.fill(255);
  const sharp = measure(a, b, difference);
  const { score: layout } = measure(await load(reference, 8), await load(picture, 8));
  const height = Math.min(b.height, y1 + 40);
  const sheet = new OffscreenCanvas(b.width * 3 + 20, height);
  const context = sheet.getContext("2d");
  context.drawImage(a.canvas, 0, 0);
  context.drawImage(b.canvas, b.width + 10, 0);
  context.putImageData(difference, b.width * 2 + 20, 0);
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { ...sharp, layout, sheet: btoa(binary) };
};

const folders = ["hub", "hub/component-audit", "hub/bundled-plugins", "plugin-recommendation-production"];
const files = folders.flatMap((folder) => readdirSync(join(refs, folder)).filter((file) => file.endsWith(".png") && plan(basename(file, ".png"))).map((file) => join(folder, file)));
const site = await serveHarness(0, buildHub);
const page = await openHarness(site.origin);
const scores = {};
try {
  for (const folder of ["pages", "sheets"]) mkdirSync(join(out, folder), { recursive: true });
  for (const file of files.filter((name) => positionals.length === 0 || positionals.some((part) => name.includes(part)))) {
    const reference = readFileSync(join(refs, file));
    const [width, height] = [reference.readUInt32BE(16) / 2, reference.readUInt32BE(20) / 2];
    const name = basename(file, ".png");
    const { query, open } = plan(name);
    await page.size(width, height, 2);
    await page.open({ scene: "hub", ...query });
    await page.evaluate("(() => { const style = document.createElement('style'); style.textContent = '* { animation: none !important; transition: none !important; caret-color: transparent !important }'; document.head.append(style); })()");
    await page.settle();
    if (open) {
      await page.evaluate("document.querySelector('.hp-row .hb-glyph-button').click()");
      await page.settle();
      await page.evaluate("document.querySelector('.hb-menu-row').click()");
    }
    await page.mouse("mouseMoved", { x: width - 1, y: height - 1 });
    await page.evaluate("document.activeElement?.blur()");
    await page.settle();
    const area = open ? await page.evaluate("(() => { const { x, y, right, bottom } = document.querySelector('.hb-dialog').getBoundingClientRect(); return [x, y, right, bottom]; })()")
      : [SIDEBAR, 0, width, Math.min(height, await page.evaluate("document.querySelector('.hb-page:not([data-hidden]) .hb-column').lastElementChild.getBoundingClientRect().bottom + 8"))];
    const picture = await page.screenshot();
    writeFileSync(join(out, "pages", `${name}.png`), picture);
    const { sheet, ...score } = await page.evaluate(`(${compareInPage})(${JSON.stringify(reference.toString("base64"))}, ${JSON.stringify(picture.toString("base64"))}, ${JSON.stringify(area)})`);
    scores[name] = Object.fromEntries(Object.entries(score).map(([key, value]) => [key, Number(value.toFixed(2))]));
    writeFileSync(join(out, "sheets", `${name}.png`), Buffer.from(sheet, "base64"));
  }
  writeFileSync(join(out, positionals.length === 0 ? "scores-pages.json" : "scores-pages-part.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await page.close();
  await site.close();
}
console.table(scores);
