#!/usr/bin/env node
/**
 * Draws every dock picture of the Swift gallery (PickyTests/PickyHUDDockChromeTests.swift, `scripts/render-ui-gallery.sh
 * dock-chrome`) from the same fixture in headless Chrome and measures how far apart the two are.
 *
 *   node web/desktop/tools/compare-dock.mjs --refs DIR --out DIR [--fonts bundled] [name-part ...]
 *
 * Writes `<out>/pages/<name>.png`, `<out>/sheets/<scene>.png` (reference, page, difference) and `<out>/scores.json`. The
 * offscreen Swift renderer leaves out what carries a shadow or a material: the shell's surface, its border, the minimized
 * button's tile and a selected row's neighbours stay transparent there, so the page leaves the same parts out. Pictures are
 * compared over the theme's surface color, each converted to sRGB by the browser that decodes them.
 *
 * The pictures use the Mac's fonts, which the pages do not ship. By default the page borrows them too, so that the numbers are about
 * everything else; `--fonts bundled` compares what a Windows user sees.
 *
 * `score` is the mean absolute channel difference in percent of full scale over the whole picture; `ink` the same over the
 * pixels either picture draws; `far` the share of drawn pixels that differ by more than 25%.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { driver, openCheckTab, serveRecordings } from "./browser.mjs";

const { values, positionals } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" }, fonts: { type: "string", default: "system" } }, allowPositionals: true });
if (!values.refs || !values.out) throw new Error("--refs <pictures of the Swift gallery> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];
const names = readdirSync(refs).filter((file) => file.endsWith(".png")).map((file) => file.slice(0, -4))
  .filter((name) => positionals.length === 0 || positionals.some((part) => name.includes(part))).sort();

/** The pictures over a wallpaper are transparent as well: they are the medium vertical expanded group once more. */
const sceneOf = (name) => (name.startsWith("backdrop-") ? `m-${name.split("-")[1]}-vertical-expanded-group` : name);
/** The font variables of tokens.css, which desktop-fonts.css replaces. */
const MAC_FONTS = ':root { --hud-font-family: -apple-system, BlinkMacSystemFont, system-ui, "Apple SD Gothic Neo", sans-serif; --hud-font-family-rounded: ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif; }';
const HIDE = (values.fonts === "system" ? MAC_FONTS : "") + ".dock-surface { display: none } .dock-minimized { background: none !important; box-shadow: none !important } * { animation: none !important; transition: none !important; caret-color: transparent !important } html, body { background: transparent !important }";

/** Runs in the page: decodes both, composes them over the surface, measures, and draws reference | page | difference. */
const compareInPage = async (reference, page, surface) => {
  const load = async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const drawn = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = surface;
    context.fillRect(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, drawn, data: context.getImageData(0, 0, bitmap.width, bitmap.height), canvas };
  };
  const [a, b] = [await load(reference), await load(page)];
  if (a.width !== b.width || a.height !== b.height) return { size: [a.width, a.height, b.width, b.height] };
  const difference = new ImageData(a.width, a.height);
  let [total, inkTotal, ink, far] = [0, 0, 0, 0];
  for (let i = 0; i < a.drawn.length; i += 4) {
    const apart = (Math.abs(a.data.data[i] - b.data.data[i]) + Math.abs(a.data.data[i + 1] - b.data.data[i + 1]) + Math.abs(a.data.data[i + 2] - b.data.data[i + 2])) / 3;
    total += apart;
    if (a.drawn[i + 3] > 0 || b.drawn[i + 3] > 0) {
      ink += 1;
      inkTotal += apart;
      if (apart > 64) far += 1;
    }
    difference.data.set([255, 255 - Math.min(255, apart * 2), 255 - Math.min(255, apart * 2), 255], i);
  }
  const sheet = new OffscreenCanvas(a.width * 3 + 20, a.height);
  const context = sheet.getContext("2d");
  context.drawImage(a.canvas, 0, 0);
  context.drawImage(b.canvas, a.width + 10, 0);
  context.putImageData(difference, a.width * 2 + 20, 0);
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const pixels = a.drawn.length / 4;
  return { score: total / pixels / 2.55, ink: ink ? inkTotal / ink / 2.55 : 0, far: ink ? (far / ink) * 100 : 0, strip: btoa(binary), width: sheet.width, height: sheet.height };
};

/** One tall picture per scene: every size, theme and orientation under its name. */
const stackInPage = async (strips) => {
  const label = 22;
  const canvas = new OffscreenCanvas(Math.max(...strips.map((strip) => strip.width)), strips.reduce((sum, strip) => sum + strip.height + label, 0));
  const context = canvas.getContext("2d");
  context.fillStyle = "#777";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = "14px sans-serif";
  let y = 0;
  for (const strip of strips) {
    context.fillStyle = "#fff";
    context.fillText(strip.label, 6, y + 16);
    context.drawImage(await createImageBitmap(new Blob([Uint8Array.from(atob(strip.png), (c) => c.charCodeAt(0))])), 0, y + label);
    y += strip.height + label;
  }
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};

const site = await serveRecordings();
const tab = driver(await openCheckTab());
const scores = {};
const strips = new Map();
try {
  for (const folder of ["pages", "sheets"]) mkdirSync(join(out, folder), { recursive: true });
  await tab.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const name of names) {
    const reference = readFileSync(join(refs, `${name}.png`));
    const [width, height] = [reference.readUInt32BE(16), reference.readUInt32BE(20)];
    await tab.size(width / 2, height / 2, 2);
    await tab.open(`${site.origin}/?lang=ko&reference=${sceneOf(name)}`);
    await tab.evaluate(`(() => { const style = document.createElement("style"); style.textContent = ${JSON.stringify(HIDE)}; document.head.append(style); return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))); })()`);
    const page = await tab.screenshot();
    writeFileSync(join(out, "pages", `${name}.png`), page);
    const surface = name.includes("dark") ? "#171918" : "#ffffff";
    const { strip, ...result } = await tab.evaluate(`(${compareInPage})(${JSON.stringify(reference.toString("base64"))}, ${JSON.stringify(page.toString("base64"))}, ${JSON.stringify(surface)})`);
    scores[name] = result;
    if (!strip) { console.error(`${name}: sizes differ ${result.size}`); continue; }
    const scene = /^[sml]-/.test(name) ? name.split("-").slice(3).join("-") : name.split("-")[0];
    strips.set(scene, [...(strips.get(scene) ?? []), { label: `${name}   score ${result.score.toFixed(2)}%   ink ${result.ink.toFixed(2)}%   far ${result.far.toFixed(2)}%`, png: strip, width: result.width, height: result.height }]);
  }
  for (const [scene, parts] of strips) writeFileSync(join(out, "sheets", `${scene}.png`), Buffer.from(await tab.evaluate(`(${stackInPage})(${JSON.stringify(parts)})`), "base64"));
  writeFileSync(join(out, "scores.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await tab.close();
  await site.close();
}
const rows = Object.entries(scores);
const of = (key) => rows.map(([, score]) => score[key]).filter((value) => value !== undefined).sort((a, b) => a - b);
for (const key of ["score", "ink", "far"]) {
  const list = of(key);
  console.log(`${key.padEnd(6)} median ${list[Math.floor(list.length / 2)]?.toFixed(2)}%  max ${list.at(-1)?.toFixed(2)}%`);
}
for (const [name, score] of rows.sort((a, b) => (b[1].ink ?? 100) - (a[1].ink ?? 100)).slice(0, 12)) console.log(`${name.padEnd(44)} score ${score.score?.toFixed(2)}  ink ${score.ink?.toFixed(2)}  far ${score.far?.toFixed(2)}`);
console.log(`${rows.length} pictures, sheets in ${join(out, "sheets")}`);
