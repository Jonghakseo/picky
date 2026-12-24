#!/usr/bin/env node
/**
 * What a frame of the overlay costs the page's thread while something moves, on a processor slowed down four times: 24 drawings being
 * drawn on a 1920 x 1080 display, a long stroke of ink with its trail, and the companion in flight along a pointer path.
 *
 *   node web/ui/tools/overlay-harness/speed.mjs [--rate 4] [--report] [case ...]
 *
 * A frame is Chrome's own `ProxyMain::BeginMainFrame`: the clock's step, drawing the components, style, layout, paint and commit. Its
 * processor time counts, so what else runs on the machine does not. The graphics card's part is not in it: headless Chrome has none.
 * The target is one frame at 60 Hz at p95.
 */
import { cpus, loadavg } from "node:os";
import { parseArgs } from "node:util";
import { openHarness } from "../review-harness/browser.mjs";
import { serveHarness } from "./build.mjs";

const { values, positionals } = parseArgs({ options: { rate: { type: "string", default: "4" }, report: { type: "boolean" } }, allowPositionals: true });
const FRAME_MS = 16.7;
const FRAMES = 360;
/** `canvas` draws the strokes of `drawings` the other way, for comparison. */
const CASES = ["drawings", "canvas", "ink", "companion"];
const share = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0;

const site = await serveHarness();
const page = await openHarness(site.origin);
let slow = 0;
try {
  await page.size(1920, 1080);
  for (const name of CASES.filter((one) => positionals.length === 0 || positionals.includes(one))) {
    let best;
    // Other work on the machine only makes a run slower.
    for (let run = 0; run < 3; run += 1) {
      await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      await page.open({ scene: `busy-${name}` });
      await page.send("Emulation.setCPUThrottlingRate", { rate: Number(values.rate) });
      const events = [];
      const done = page.traced(events);
      await page.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["cc", "benchmark"] } });
      const late = await page.evaluate(`new Promise((resolve) => {
        const ticks = [];
        const tick = (now) => {
          ticks.push(now);
          if (ticks.length > ${FRAMES}) return resolve(ticks.slice(1).filter((one, index) => one - ticks[index] > 25).length / ${FRAMES});
          harness.frame(ticks.length);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })`);
      await page.send("Tracing.end");
      await done;
      const work = events.filter(({ name: event, ph, tdur }) => event === "ProxyMain::BeginMainFrame" && ph === "X" && tdur > 0).map(({ tdur }) => tdur / 1000).sort((a, b) => a - b);
      const result = { frames: work.length, p50: share(work, 0.5), p95: share(work, 0.95), max: work.at(-1) ?? 0, late };
      if (!best || result.p95 < best.p95) best = result;
    }
    const isSlow = best.p95 > FRAME_MS || best.frames < FRAMES / 2;
    if (isSlow && name !== "canvas") slow += 1;
    console.log(`${isSlow ? "SLOW" : "ok  "} ${name.padEnd(10)} p50 ${best.p50.toFixed(1)}  p95 ${best.p95.toFixed(1)}  max ${best.max.toFixed(1)} ms over ${best.frames} frames, ${(best.late * 100).toFixed(1)}% late`);
  }
} finally {
  await page.close();
  await site.close();
}
console.log(`${cpus()[0].model}, load ${loadavg()[0].toFixed(1)}, processor slowed ${values.rate} times`);
if (slow > 0 && !values.report) process.exitCode = 1;
