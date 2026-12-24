#!/usr/bin/env node
/**
 * Draws the Hub in the scenes of the Mac's render gallery (`scripts/render-ui-gallery.sh hub`) and measures how far apart the two are.
 *
 *   node web/ui/tools/hub-harness/compare.mjs --refs DIR --out DIR [name-part ...]
 *
 * Three ways, by picture:
 * - A part or a dialog: the same rectangle of both.
 * - The window: the sidebar only, for pages that no package has brought yet. The English pictures show raw catalog keys in the
 *   footer (`hub.dock.control`), a fault of that gallery, so they are compared down to the footer; the Korean ones whole.
 * - A long page: block by block. Rows that only a Mac has are not on the page, so everything after one stands higher. Each heading
 *   and row is looked for in the reference near where the last one was found, and `drift` is how far its place is from there.
 * - A page that has every row the Mac has (`WHOLE`): the same points of both, from the sidebar's edge to the end of what it draws.
 *
 * Writes `<out>/pages`, `<out>/sheets` (reference, page, difference) and `<out>/scores.json`. For a long page, `content` is the share of
 * the page that the compared blocks cover: a low number means the score is mostly the sidebar's.
 * `score` is the mean absolute channel
 * difference in percent of full scale; `far` the share of pixels that differ by more than 25%; `layout` the score after both are
 * blurred by 4 points, which leaves places and colors and drops letter shapes.
 */
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openHarness, serveHarness } from "../review-harness/browser.mjs";
import { buildHub } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" } }, allowPositionals: true });
if (!values.refs || !values.out) throw new Error("--refs <reference pictures> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];

const PAGES = ["conversation", "inbox", "meetings", "dashboard", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "settings"];
/** Pages that are drawn whole. A package that finishes a page adds it here. */
// One page per line, so branches that finish a page merge with a trivial conflict at most.
const FINISHED = [
  "settings",
  "remote",
  "statistics",
  "vault",
  "meetings",
  "plugins",
  "integrations",
  "memory",
  "calendar",
  "guides",
  "dashboard",
  "inbox",
  "conversation",
];
/** The parts of a page that are looked for in the reference one by one. A package adds its page's parts on a line of its own. */
const BLOCKS = [
  ".hb-page-header, .hs-badges, .hs-group > header, .hb-card-heading, .hb-row, .hb-row-content, .hb-disclosure, .hb-card-note, .hb-subheading, .hb-subsection-title, .hb-notice, .hb-device, .hb-column > .hb-inline, .hs-section > .hb-inline",
  ".st-tabs, .st-streak, .st-calendar, .st-filter, .st-hours, .st-distribution, .st-table, .st-caption, .st-banner, .st-tiles > *, .st-total, .st-awards, .st-footer",
  ".hm-header, .hm-page > .hb-empty",
].join(", ");
/** Pages that compare-hub-plugins.mjs measures whole, point for point. Here only their sidebar is compared, and the table says so. */
const MEASURED_ELSEWHERE = ["plugins", "integrations", "memory"];
/** Pages with every row a Mac has, so nothing has to be looked for: they are compared point for point, without the sidebar. */
const WHOLE = ["calendar", "guides", "dashboard", "inbox", "conversation"];
/** The end of what the shown page draws; a page that scrolls by itself fills the window. */
const pageInPage = "(() => { const column = document.querySelector('.hb-page:not([data-hidden]) .hb-column'); const { bottom } = column ? column.lastElementChild.getBoundingClientRect() : { bottom: innerHeight }; return [{ x: 190, y: 0, width: innerWidth - 190, height: Math.min(innerHeight, Math.ceil(bottom) + 8) }]; })()";
const kindOf = (page) => (WHOLE.includes(page) ? "point" : FINISHED.includes(page) && !MEASURED_ELSEWHERE.includes(page) ? "page" : "sidebar");
/** The tab a statistics picture shows. */
const STATISTICS_TAB = { statisticsBadges: "badges", statisticsHallOfFame: "hallOfFame" };
/** How much of the page right of the sidebar the compared parts cover, in percent. Parts may lie inside each other, so it is an upper bound. */
const covered = (blocks, width, height) => Math.min(100, Math.round((100 * blocks.reduce((sum, block) => sum + Math.max(0, Math.min(block.x + block.width, width) - Math.max(block.x, 190)) * Math.max(0, Math.min(block.y + block.height, height) - Math.max(block.y, 0)), 0)) / ((width - 190) * height)));

/** What to open for a reference, and how to compare it. */
function plan(file, width, height) {
  const name = basename(file, ".png");
  const theme = name.includes("light") ? "light" : "dark";
  let match = /^hub-([a-z]+?)-(wide|narrow)-(dark|light)$/i.exec(name);
  if (match) {
    const page = { pluginDetail: "plugins", guideViewer: "guides", statisticsReset: "settings", statisticsBadges: "statistics", statisticsHallOfFame: "statistics" }[match[1]] ?? match[1];
    if (match[1] === "statisticsReset") return { query: { scene: "hub", page, theme, lang: "en" }, press: "#hub-statistics-reset", kind: "dialog" };
    if (match[1] === "guideViewer") return { query: { scene: "hub", page, theme, lang: "en" }, press: ".hg-card", kind: "dialog" };
    if (match[1] === "pluginDetail") return undefined;
    return { query: { scene: "hub", page, theme, lang: "en", ...(STATISTICS_TAB[match[1]] ? { tab: STATISTICS_TAB[match[1]] } : {}) }, kind: kindOf(page), part: [0, 0, width, height], footer: 250 };
  }
  match = /^([a-z]+)-(1020|760)-(?:(dark|light)-)?(100|130)(-steer)?$/.exec(name);
  if (match && PAGES.includes(match[1])) return { query: { scene: "hub", page: match[1], theme, lang: "ko", scale: String(Number(match[4]) / 100), ...(match[5] ? { steer: "" } : {}) }, kind: kindOf(match[1]), footer: 0 };
  match = /^name-editor-(.+)-(en|ko)-(dark|light)$/.exec(name);
  if (match) return { query: { scene: "name", state: match[1], theme, lang: match[2] }, kind: "whole" };
  match = /^hub-(dashboardNameOnboarding|conversationName-(?:default|long))-(?:wide|narrow)-(?:dark|light)-(en|ko)$/.exec(name);
  if (match) return { query: { scene: "hub", page: match[1].startsWith("dashboard") ? "dashboard" : "conversation", theme, lang: match[2], ...(match[1].startsWith("dashboard") ? { name: "unset" } : match[1].endsWith("long") ? { agent: "Lumi, Research Assistant" } : {}) }, kind: "point" };
  if (name.startsWith("guide-card-130-")) return { query: { scene: "guideCard", theme, lang: "en", scale: "1.3" }, kind: "card" };
  match = /^stt-fields-hub-/.exec(name);
  if (match) return { query: { scene: "fields", theme, lang: "ko" }, kind: "whole" };
  if (name.startsWith("disclosure-expanded")) return { query: { scene: "disclosure", theme, lang: "ko" }, kind: "whole" };
  return undefined;
}

/**
 * Runs in the page: finds each block in the reference, measures, and draws reference | page | difference. `reach` is how far a row
 * only the Mac has may push the next one: none in the `hub-` pictures, whose headings show a raw key and would match elsewhere.
 */
const compareInPage = async (reference, page, blocks, reach) => {
  const load = async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const draw = (blur, scale) => {
      const canvas = new OffscreenCanvas(bitmap.width * scale, bitmap.height * scale);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.filter = blur ? `blur(${blur}px)` : "none";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { canvas, width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
    };
    return { sharp: draw(0, 1), soft: draw(8, 1), small: draw(1, 0.5) };
  };
  const [a, b] = (await Promise.all([load(reference), load(page)])).map((picture) => ({ ...picture, height: picture.sharp.height }));
  const measure = (one, other, box, shift, step, difference) => {
    let [total, far, count] = [0, 0, 0];
    for (let y = box.y; y < box.y + box.height; y += step) for (let x = box.x; x < box.x + box.width; x += step) {
      const [i, j] = [((y + shift) * one.width + x) * 4, (y * other.width + x) * 4];
      if (i < 0 || i >= one.data.length) { total += 255; count += 1; continue; }
      const apart = (Math.abs(one.data[i] - other.data[j]) + Math.abs(one.data[i + 1] - other.data[j + 1]) + Math.abs(one.data[i + 2] - other.data[j + 2])) / 3;
      total += apart;
      if (apart > 64) far += 1;
      count += 1;
      const cut = 255 - Math.min(255, apart * 2);
      difference?.data.set([255, cut, cut, 255], j);
    }
    return { total, far, count };
  };
  const difference = new ImageData(b.sharp.width, b.sharp.height);
  difference.data.fill(255);
  const sums = { total: 0, far: 0, count: 0, soft: 0 };
  const drifts = [];
  const placed = [];
  let shift = 0;
  for (const { x, y, width, height, isFree, text } of blocks) {
    // The picture ends inside the last cards: what a missing row may have pushed out of it cannot be compared.
    if (isFree && y + shift + height > a.height / 2 - 100 && a.height > 4_000) continue;
    if (isFree) {
      const small = { x: Math.round(x), y: Math.round(y), width: Math.floor(width), height: Math.floor(height) };
      let best = { cost: Infinity, at: shift };
      for (let candidate = shift - 14; candidate <= shift + reach; candidate += 1) {
        const { total, count } = measure(a.small, b.small, small, candidate, 2);
        // The nearest of equals: a row's empty half looks the same everywhere.
        const cost = total / count + Math.abs(candidate - shift) * 0.004;
        if (cost < best.cost) best = { cost, at: candidate };
      }
      const drift = best.at - shift;
      drifts.push({ text, drift });
      shift = best.at;
    }
    const box = { x: Math.round(x * 2), y: Math.round(y * 2), width: Math.floor(width * 2), height: Math.floor(height * 2) };
    // Then to the half point.
    let fine = { score: Infinity, by: 0 };
    for (const by of isFree ? [-1, 0, 1] : [0]) {
      const { total, count } = measure(a.sharp, b.sharp, box, shift * 2 + by, 2);
      if (total / count < fine.score) fine = { score: total / count, by };
    }
    const at = shift * 2 + fine.by;
    const sharp = measure(a.sharp, b.sharp, box, at, 1, difference);
    const soft = measure(a.soft, b.soft, box, at, 1);
    sums.total += sharp.total;
    sums.far += sharp.far;
    sums.count += sharp.count;
    sums.soft += soft.total;
    placed.push({ box, at });
  }
  const { width, height } = b.sharp;
  const sheet = new OffscreenCanvas(width * 3 + 20, height);
  const context = sheet.getContext("2d");
  context.fillStyle = "#888";
  context.fillRect(0, 0, sheet.width, height);
  for (const { box, at } of placed) context.drawImage(a.sharp.canvas, box.x, box.y + at, box.width, box.height, box.x, box.y, box.width, box.height);
  context.drawImage(b.sharp.canvas, width + 10, 0);
  context.putImageData(difference, width * 2 + 20, 0);
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { score: sums.total / sums.count / 2.55, far: (sums.far / sums.count) * 100, layout: sums.soft / sums.count / 2.55, drifts, sheet: btoa(binary) };
};

const blocksInPage = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((node) => !node.parentElement.closest(".hb-disclosure-content") && node.offsetHeight > 0).map((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height, isFree: true, text: node.textContent.slice(0, 24) }; }).filter(({ y, height }) => y >= 0 && y + height <= innerHeight).sort((one, other) => one.y - other.y)`;

const files = ["", "component-audit", "settings-full", "settings-fields", "main-agent-name"].flatMap((folder) => readdirSync(join(refs, folder)).filter((file) => file.endsWith(".png")).map((file) => join(folder, file)));
/** The guides' pictures (100 MB) are read where they are. */
const buildWithMedia = async (folder) => {
  await buildHub(folder);
  symlinkSync(fileURLToPath(new URL("../../../../Picky/Resources/HubGuides", import.meta.url)), join(folder, "media"), "dir");
};
const site = await serveHarness(0, buildWithMedia);
const page = await openHarness(site.origin);
const scores = {};
try {
  for (const folder of ["pages", "sheets"]) mkdirSync(join(out, folder), { recursive: true });
  for (const file of files.filter((name) => positionals.length === 0 || positionals.some((part) => name.includes(part))).sort()) {
    const reference = readFileSync(join(refs, file));
    const [width, height] = [reference.readUInt32BE(16) / 2, reference.readUInt32BE(20) / 2];
    const scene = plan(file, width, height);
    if (!scene) continue;
    const name = basename(file, ".png");
    await page.size(width, height, 2);
    await page.open({ ...scene.query, media: "/media" });
    await page.evaluate("(() => { const style = document.createElement('style'); style.textContent = '* { animation: none !important; transition: none !important; caret-color: transparent !important }'; document.head.append(style); })()");
    await page.until("the guides' covers are drawn", "[...document.querySelectorAll('.hg-cover canvas')].every((canvas) => { const { left, right, top, bottom } = canvas.getBoundingClientRect(); return right < 0 || bottom < 0 || left > (canvas.closest('.hd-guides') ?? document.body).getBoundingClientRect().right - 1 || top > innerHeight || canvas.width !== 300; })");
    if (scene.press) await page.evaluate(`document.querySelector(${JSON.stringify(scene.press)}).click()`);
    // The gallery draws outside a window, where nothing has scrolled yet. The question's bar comes with the scrolling.
    if (scene.kind === "point") await page.evaluate("(() => { const box = document.querySelector('.hv-scroll, .hc-week-scroll'); if (!box) return; const style = document.createElement('style'); style.textContent = '.hv-bar { display: none !important }'; document.head.append(style); box.scrollTop = 0; })()");
    await page.mouse("mouseMoved", { x: width - 1, y: height - 1 });
    await page.evaluate("document.activeElement?.blur()");
    await page.settle();
    const sidebar = { x: 0, y: 0, width: 190, height: height - (scene.footer ?? 0) };
    const blocks = scene.kind === "whole" ? [{ x: 0, y: 0, width, height }]
      : scene.kind === "dialog" ? [await page.box(".hb-dialog")]
        : scene.kind === "card" ? [await page.box(".hg-card")]
        : scene.kind === "sidebar" ? [sidebar]
        : scene.kind === "point" ? await page.evaluate(pageInPage)
          : [sidebar, ...await page.evaluate(blocksInPage(BLOCKS))];
    const picture = await page.screenshot();
    writeFileSync(join(out, "pages", `${name}.png`), picture);
    const { sheet, drifts, ...score } = await page.evaluate(`(${compareInPage})(${JSON.stringify(reference.toString("base64"))}, ${JSON.stringify(picture.toString("base64"))}, ${JSON.stringify(blocks)}, ${name.startsWith("hub-") ? 14 : 330})`);
    const jumps = drifts.filter(({ drift }) => drift > 24);
    const steps = drifts.filter(({ drift }) => drift <= 24 && drift !== 0);
    scores[name] = { ...Object.fromEntries(Object.entries(score).map(([key, value]) => [key, Number(value.toFixed(2))])), compared: scene.kind, ...(scene.kind === "page" ? { content: covered(blocks.slice(1), width, height) } : scene.kind === "point" ? { content: covered(blocks, width, height) } : {}), ...(drifts.length > 0 ? { blocks: drifts.length, moved: steps, skipped: jumps } : {}) };
    writeFileSync(join(out, "sheets", `${name}.png`), Buffer.from(sheet, "base64"));
  }
  writeFileSync(join(out, positionals.length === 0 ? "scores.json" : "scores-part.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await page.close();
  await site.close();
}
console.table(Object.fromEntries(Object.entries(scores).map(([name, { moved, skipped, ...score }]) => [name, { ...score, ...(moved ? { moved: moved.length, most: Math.max(0, ...moved.map(({ drift }) => Math.abs(drift))), skipped: skipped.length } : {}) }])));
// A page whose parts are not in BLOCKS is compared by its sidebar, and at most its header, alone: its score says little about the page.
// (`content` alone does not tell: an empty page draws little, and all of it may have been compared.)
const thin = Object.entries(scores).filter(([, { compared, blocks = 0 }]) => compared === "page" && blocks < 2).map(([name]) => name);
if (thin.length > 0) console.log(`\nOnly the sidebar and at most the header were compared in these ${thin.length} pictures: ${thin.join(", ")}.\nTheir scores say little about the pages. Add the pages' parts to BLOCKS.`);
