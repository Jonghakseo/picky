#!/usr/bin/env node
/**
 * Pictures of what has no reference on the Mac, and of the recorded turns moment by moment.
 *
 *   node web/ui/tools/overlay-harness/shots.mjs --out DIR [scene ...]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { out: { type: "string" } }, allowPositionals: true });
if (!values.out) throw new Error("--out <folder outside the repository> is required");
const out = resolve(values.out, "scenes");

/** Seconds of a turn worth a look: `contracts/voice/turn/`, the scenarios page.tsx names. */
const MOMENTS = { turn: [0.5, 1.1, 1.35, 1.9, 2.1, 3.2, 4.8, 6], drawings: [0.3, 3.1, 3.3, 3.5, 3.9, 4.5, 10.6, 11.4] };
const STILLS = { every: [800, 600], spotlight: [800, 600], ink: [800, 600], pills: [480, 760], bubbles: [420, 860], history: [342, 420], composer: [342, 120], question: [380, 420] };

const site = await serveHarness();
const page = await openHarness(site.origin);
const wants = (name) => positionals.length === 0 || positionals.includes(name);
try {
  mkdirSync(out, { recursive: true });
  for (const theme of ["light", "dark"]) {
    for (const [scene, [width, height]] of Object.entries(STILLS).filter(([name]) => wants(name))) {
      await page.size(width, height, 2);
      await page.open({ scene, theme });
      await page.evaluate("new Promise((done) => setTimeout(done, 300))");
      writeFileSync(join(out, `${scene}-${theme}.png`), await page.screenshot());
    }
    for (const [scene, moments] of Object.entries(MOMENTS).filter(([name]) => wants(name))) {
      await page.size(800, 600, 1);
      await page.open({ scene, theme, still: "" });
      const frames = [];
      for (const moment of moments) {
        await page.evaluate(`harness.at(${moment})`);
        await page.settle();
        await page.settle();
        frames.push((await page.screenshot()).toString("base64"));
      }
      const sheet = await page.evaluate(`(async (frames, moments) => {
        const canvas = new OffscreenCanvas(4 * 810, Math.ceil(frames.length / 4) * 630);
        const context = canvas.getContext("2d");
        context.fillStyle = "#777"; context.fillRect(0, 0, canvas.width, canvas.height); context.fillStyle = "#fff"; context.font = "20px sans-serif";
        for (const [index, frame] of frames.entries()) {
          const [x, y] = [(index % 4) * 810, Math.floor(index / 4) * 630];
          context.fillText(moments[index] + " s", x + 6, y + 22);
          context.drawImage(await createImageBitmap(await (await fetch("data:image/png;base64," + frame)).blob()), x, y + 30);
        }
        const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
        return btoa(binary);
      })(${JSON.stringify(frames)}, ${JSON.stringify(moments)})`);
      writeFileSync(join(out, `${scene}-${theme}.png`), Buffer.from(sheet, "base64"));
    }
  }
} finally {
  await page.close();
  await site.close();
}
console.log(`pictures in ${out}`);
