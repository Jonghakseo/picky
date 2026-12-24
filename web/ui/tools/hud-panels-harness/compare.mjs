#!/usr/bin/env node
/**
 * Draws the work process panel in the states of the Mac's reference pictures and measures how far apart the two are, as the review
 * harness does (../review-harness/compare.mjs says what `score`, `far` and `layout` are).
 *
 *   node web/ui/tools/hud-panels-harness/compare.mjs --refs RENDER_GALLERY --out DIR
 *
 * `work-process-production` is the Mac's own panel. `thinking-panel-real` is the proposal it was built from: other words and icons in
 * the rows, a caret after live text, wider gaps between calls. Only its panel is compared, and only `layout` says something there.
 * Both draw the Pi session of `thinking-panel-real/fixture.json`. No other panel has a reference picture.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const { values } = parseArgs({ options: { refs: { type: "string" }, out: { type: "string" } } });
if (!values.refs || !values.out) throw new Error("--refs <render gallery> and --out <folder outside the repository> are required");
const [refs, out] = [resolve(values.refs), resolve(values.out)];
const { turns } = JSON.parse(readFileSync(join(refs, "thinking-panel-real/fixture.json"), "utf8"));

const production = (name, turn, cut) => ({ folder: "work-process-production", name, turn, cut, frame: [0, 0, 480, 560] });
const proposal = (name, turn, cut, width = 480, follows = true) => ({ folder: "thinking-panel-real", name, turn, cut, frame: [472, 16, width, 560], follows });
const pictures = [
  production("p1-live", 0, { thoughtCut: 3, isRunning: true }), production("p2-running-tool", 0, { toolCut: 10, isRunning: true }), production("p3-long", 1, { isRunning: false }),
  proposal("01-live", 0, { thoughtCut: 3, isRunning: true }), proposal("01b-reading", 1, { toolCut: 6, isRunning: true }), proposal("01c-working", 0, { toolCut: 10, isRunning: true }),
  proposal("02-finished", 0, { isRunning: false }, 480, false), proposal("03-long", 1, { isRunning: false }, 480, false),
].flatMap((picture) => ["light", "dark"].map((theme) => ({ ...picture, theme })));
pictures.push({ ...proposal("04-single", 2, { isRunning: false }, 480, false), theme: "dark" }, { ...proposal("05-narrow", 0, { thoughtCut: 3, isRunning: true }, 420), theme: "dark" });

/** Runs in the page: cuts the reference's part out, measures, and draws reference | page | difference. */
const compareInPage = async (reference, picture, [x, y, width, height]) => {
  const load = async (base64, left, top) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    return [false, true].map((isSoft) => {
      const canvas = new OffscreenCanvas(width * 2, height * 2);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.filter = isSoft ? "blur(8px)" : "none";
      context.drawImage(bitmap, -left * 2, -top * 2);
      return { canvas, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
    });
  };
  const [a, b] = [await load(reference, x, y), await load(picture, 0, 0)];
  const difference = new ImageData(width * 2, height * 2);
  const measure = (first, second, marks) => {
    let [total, far] = [0, 0];
    for (let i = 0; i < first.length; i += 4) {
      const apart = (Math.abs(first[i] - second[i]) + Math.abs(first[i + 1] - second[i + 1]) + Math.abs(first[i + 2] - second[i + 2])) / 3;
      total += apart;
      if (apart > 64) far += 1;
      marks?.data.set([255, 255 - Math.min(255, apart * 2), 255 - Math.min(255, apart * 2), 255], i);
    }
    return { score: total / (first.length / 4) / 2.55, far: (far / (first.length / 4)) * 100 };
  };
  const sharp = measure(a[0].data, b[0].data, difference);
  const sheet = new OffscreenCanvas(width * 6 + 20, height * 2);
  const context = sheet.getContext("2d");
  context.drawImage(a[0].canvas, 0, 0);
  context.drawImage(b[0].canvas, width * 2 + 10, 0);
  context.putImageData(difference, width * 4 + 20, 0);
  const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: "image/png" })).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { ...sharp, layout: measure(a[1].data, b[1].data).score, sheet: btoa(binary) };
};

const site = await serveHarness();
const page = await openHarness(site.origin);
const scores = {};
try {
  mkdirSync(join(out, "sheets"), { recursive: true });
  // The pictures' times are Seoul's.
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Seoul" });
  for (const { folder, name, theme, turn, cut, frame, follows } of pictures) {
    await page.size(frame[2], frame[3], 2);
    await page.open({ scene: "none", theme });
    await page.evaluate(`harness.draw(harness.recordedWork(${JSON.stringify(turns[turn])}, ${JSON.stringify(cut)}))`);
    await page.until("the panel is drawn", "document.querySelector('.pn-work-list')");
    await page.settle();
    // The Mac's still picture was taken before its list had scrolled.
    if (!follows) await page.evaluate("document.querySelector('.pn-work-list').scrollTop = 0");
    await page.settle();
    const picture = await page.screenshot();
    const reference = readFileSync(join(refs, folder, `${name}-${theme}.png`));
    const { sheet, ...score } = await page.evaluate(`(${compareInPage})(${JSON.stringify(reference.toString("base64"))}, ${JSON.stringify(picture.toString("base64"))}, ${JSON.stringify(frame)})`);
    const id = `${folder}/${name}-${theme}`;
    scores[id] = Object.fromEntries(Object.entries(score).map(([key, value]) => [key, Number(value.toFixed(2))]));
    writeFileSync(join(out, "sheets", `${folder}-${name}-${theme}.png`), Buffer.from(sheet, "base64"));
  }
  writeFileSync(join(out, "scores.json"), `${JSON.stringify(scores, null, 1)}\n`);
} finally {
  await page.close();
  await site.close();
}
console.table(scores);
