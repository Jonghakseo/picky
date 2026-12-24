#!/usr/bin/env node
/**
 * Draws the review window in the states of the Mac's reference pictures (.agents/skills/picky-swift-ui-mockup, "review-viewer")
 * and measures how far apart the two are.
 *
 *   node web/ui/tools/review-harness/compare.mjs --refs DIR --out DIR [name-part ...]
 *
 * The pictures were made to choose a send bar. Version A is what the Mac ships. "0-today", B and C draw the bar, the sidebar's
 * foot or a panel that were not chosen, so only the part they share with A is compared. They draw rows by hand: without expand
 * buttons, selection handles and plain hunk headers, which the page leaves out as well.
 *
 * Writes `<out>/pages/<name>.png`, `<out>/sheets/<name>.png` (reference, page, difference) and `<out>/scores.json`.
 * `score` is the mean absolute channel difference in percent of full scale; `far` the share of pixels that differ by more
 * than 25%; `layout` the score after both are blurred by 4 points, which leaves places and colors and drops letter shapes.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHarness, serveHarness } from "./browser.mjs";

const { values, positionals } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" } }, allowPositionals: true });
if (!values.refs || !values.out) throw new Error("--refs <reference pictures> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];

/** What of a picture is compared, and the window it takes to draw it. In points. */
function framing(name, width, height) {
  if (name.startsWith("a-3")) return { size: [1180, 760], selector: "dialog", part: [0, 0, width, height] };
  if (name.startsWith("0-")) return { size: [width, height], part: [0, 0, width, 690] };
  if (name.startsWith("b-")) return { size: [width, height], part: [0, 0, width, 540] };
  // The panel takes 280 points and a divider from the viewer.
  if (name === "c-1-fresh-dark" || name === "c-1-fresh-light" || name.startsWith("c-2")) return { size: [width - 281, height], part: [0, 48, width - 281, 660] };
  if (name.startsWith("c-3")) return { size: [width, height], part: [0, 48, width, 500] };
  return { size: [width, height], part: [0, 0, width, height] };
}

const HIDE = ".rv-expand, .rv-handle, .rv-code-scrollbar { display: none !important } .rv-hunk-gutter + .rv-hunk-header { visibility: hidden } * { animation: none !important; transition: none !important; caret-color: transparent !important }";
const NEW_SIDES = `harness.setState((state) => ({ ...state, newSides: new Map(state.diff.files.map((file) => {
  const lines = file.hunks[0].lines.filter((line) => line.kind !== "deletion");
  return [file.path, { state: "text", lines: [...Array(lines[0].newNumber - 1).fill(""), ...lines.map((line) => line.text)] }];
})) }))`;

/** Runs in the page: decodes both, cuts out the compared part, measures, and draws reference | page | difference. */
const compareInPage = async (reference, page, [x, y, width, height]) => {
  const load = async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const draw = (blur) => {
      const canvas = new OffscreenCanvas(width * 2, height * 2);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.filter = blur ? "blur(8px)" : "none";
      context.drawImage(bitmap, -x * 2, -y * 2);
      return { canvas, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
    };
    return { sharp: draw(false), soft: draw(true) };
  };
  const [a, b] = [await load(reference), await load(page)];
  const measure = (first, second, difference) => {
    let [total, far] = [0, 0];
    for (let i = 0; i < first.length; i += 4) {
      const apart = (Math.abs(first[i] - second[i]) + Math.abs(first[i + 1] - second[i + 1]) + Math.abs(first[i + 2] - second[i + 2])) / 3;
      total += apart;
      if (apart > 64) far += 1;
      difference?.data.set([255, 255 - Math.min(255, apart * 2), 255 - Math.min(255, apart * 2), 255], i);
    }
    return { score: total / (first.length / 4) / 2.55, far: (far / (first.length / 4)) * 100 };
  };
  const difference = new ImageData(width * 2, height * 2);
  const sharp = measure(a.sharp.data, b.sharp.data, difference);
  const sheet = new OffscreenCanvas(width * 6 + 20, height * 2);
  const context = sheet.getContext("2d");
  context.drawImage(a.sharp.canvas, 0, 0);
  context.drawImage(b.sharp.canvas, width * 2 + 10, 0);
  context.putImageData(difference, width * 4 + 20, 0);
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { ...sharp, layout: measure(a.soft.data, b.soft.data).score, sheet: btoa(binary) };
};

const names = readdirSync(refs).filter((file) => file.endsWith(".png")).map((file) => file.slice(0, -4)).filter((name) => positionals.length === 0 || positionals.some((part) => name.includes(part))).sort();
const site = await serveHarness();
const page = await openHarness(site.origin);
const scores = {};
try {
  for (const folder of ["pages", "sheets"]) mkdirSync(join(out, folder), { recursive: true });
  for (const name of names) {
    const reference = readFileSync(join(refs, `${name}.png`));
    const [width, height] = [reference.readUInt32BE(16) / 2, reference.readUInt32BE(20) / 2];
    const { size, selector, part } = framing(name, width, height);
    await page.size(...size, 2);
    await page.open({ scene: name.includes("fresh") ? "fresh" : "reviewing", theme: name.endsWith("dark") ? "dark" : "light" });
    await page.evaluate(`(() => { const style = document.createElement("style"); style.textContent = ${JSON.stringify(HIDE)}; document.head.append(style); ${NEW_SIDES}; })()`);
    await page.until("the code is colored", "document.querySelector('.rv-viewer .rv-keyword')");
    if (selector) {
      await page.click(".rv-send");
      await page.evaluate("document.querySelector('dialog textarea').focus()");
    }
    await page.mouse("mouseMoved", { x: 1, y: 1 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    let picture = await page.screenshot();
    if (selector) {
      const box = await page.box(selector);
      const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { ...box, width, height, scale: 1 } });
      picture = Buffer.from(data, "base64");
    }
    writeFileSync(join(out, "pages", `${name}.png`), picture);
    const { sheet, ...score } = await page.evaluate(`(${compareInPage})(${JSON.stringify(reference.toString("base64"))}, ${JSON.stringify(picture.toString("base64"))}, ${JSON.stringify(part)})`);
    scores[name] = { ...Object.fromEntries(Object.entries(score).map(([key, value]) => [key, Number(value.toFixed(2))])), compared: `${part[2]}x${part[3]} of ${width}x${height}` };
    writeFileSync(join(out, "sheets", `${name}.png`), Buffer.from(sheet, "base64"));
  }
  writeFileSync(join(out, "scores.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await page.close();
  await site.close();
}
console.table(scores);
