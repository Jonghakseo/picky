#!/usr/bin/env node
/**
 * Spike F1 of the Windows risk register (R-54) as a check: a diff of 50,000 rows and one of 64 MiB, on a processor slowed down
 * four times. Scrolling must stay within a 60 Hz frame at p95, the line being read must not move, and copied text must be the
 * diff's own.
 *
 *   node web/ui/tools/review-harness/speed.mjs [--rate 4] [--report] [case ...]
 *
 * A frame is Chrome's own `ProxyMain::BeginMainFrame`: scroll handlers, drawing rows, style, layout, paint and commit on the
 * page's thread. Its processor time counts, not the clock: what else runs on the machine is not this page's cost. How many frames
 * came late is by the clock. `--report` prints the numbers without failing on them.
 */
import assert from "node:assert/strict";
import { cpus, loadavg } from "node:os";
import { parseArgs } from "node:util";
import { openHarness, serveHarness } from "./browser.mjs";

const { values, positionals } = parseArgs({ options: { rate: { type: "string", default: "4" }, report: { type: "boolean" } }, allowPositionals: true });
const FRAME_MS = 16;
/** The Host refuses more than this (`MAX_DOCUMENT_BYTES`). */
const MAX_BYTES = 64 * 1024 * 1024;

const CASES = [
  ["50,000 rows", { rows: 50_000 }],
  ["50,000 rows, side by side", { rows: 50_000, layout: "split" }],
  ["50,000 rows, wrapped", { rows: 50_000, width: 160, wrap: "" }],
  ["50,000 rows in one file", { rows: 50_000, perFile: 50_000 }],
  ["64 MiB", { rows: 338_000, width: 180 }],
];
/** Pixels and pixels per second: a wheel, a flick of 16 views a second, one of 32, and code sideways. */
const GESTURES = [["wheel", 0, -9_000, 3_000], ["flick", 0, -30_000, 10_000], ["hard flick", 0, -60_000, 20_000], ["sideways", -1_500, 0, 1_500]];
/** Reported, not required: past a screen every two frames, two late frames in a row still show the next screen in time. */
const REPORTED = new Set(["hard flick"]);
/** Other work on the machine only makes a run slower, so the best of these counts. */
const RUNS = 3;

const share = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0;

async function frames(page, act) {
  const events = [];
  const done = page.traced(events);
  await page.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: ["cc", "benchmark"] } });
  await page.evaluate("(() => { globalThis.ticks = []; const tick = (now) => { ticks.push(now); globalThis.ticking = requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()");
  await act();
  const ticks = await page.evaluate("(cancelAnimationFrame(ticking), ticks)");
  await page.send("Tracing.end");
  await done;
  const work = events.filter(({ name, ph, tdur }) => name === "ProxyMain::BeginMainFrame" && ph === "X" && tdur > 0).map(({ tdur }) => tdur / 1_000).sort((a, b) => a - b);
  const gaps = ticks.slice(1).map((now, index) => now - ticks[index]);
  return { frames: work.length, p50: share(work, 0.5), p95: share(work, 0.95), max: work.at(-1) ?? 0, late: gaps.filter((gap) => gap > 25).length / Math.max(1, gaps.length) };
}

const topLine = "(() => { const box = document.querySelector('.rv-scroller').getBoundingClientRect(); const head = box.top + harness.viewport.topInset; const rows = [...document.querySelectorAll('.rv-line, .rv-split')].map((row) => [row.getBoundingClientRect().top, row.textContent]).filter(([top]) => top >= head).sort((a, b) => a[0] - b[0]); return rows[0]; })()";

/** Every change that adds or removes rows above the reader. */
const CHANGES = {
  "a comment above": "(state) => ({ ...state, comments: [{ id: 'above', text: 'long text '.repeat(60), excerpt: '', isSent: false, anchor: { path: state.diff.files[0].path, side: 'new', startLine: 5, endLine: 5, revision: 'workingTree' } }] })",
  "a file above folded": "(state) => ({ ...state, collapsedPaths: new Set([state.diff.files.length > 1 ? state.diff.files[1].path : 'none']) })",
  "it opened again": "(state) => ({ ...state, collapsedPaths: new Set() })",
  "the comment deleted": "(state) => ({ ...state, comments: [] })",
};

const site = await serveHarness();
const page = await openHarness(site.origin);
const table = {};
const problems = [];
const expect = (what, isTrue) => { if (!isTrue) problems.push(what); };
try {
  await page.size(1180, 760);
  for (const [name, query] of CASES) {
    if (positionals.length > 0 && !positionals.includes(name)) continue;
    await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await page.open({ scene: "generated", ...query });
    const generated = await page.evaluate("generated");
    assert.ok(generated.bytes <= MAX_BYTES, `${name}: ${generated.bytes} bytes is more than the Host sends`);
    await page.evaluate("harness.setState((state) => ({ ...state, collapsedPaths: new Set() }))");
    await page.settle();
    await page.send("Emulation.setCPUThrottlingRate", { rate: Number(values.rate) });
    const row = table[name] = { rows: await page.evaluate("harness.viewport.geometry.count"), MiB: Number((generated.bytes / 1_048_576).toFixed(1)) };
    for (const [gesture, xDistance, yDistance, speed] of GESTURES) {
      if (gesture === "sideways" && "wrap" in query) continue;
      let result;
      for (let run = 0; run < RUNS && !(result?.p95 <= FRAME_MS); run += 1) {
        await page.evaluate("(harness.viewport.scrollTo(harness.viewport.geometry.height / 2), harness.viewport.setCodeX(0))");
        await page.evaluate("new Promise((done) => setTimeout(done, 500))");
        const next = await frames(page, () => page.send("Input.synthesizeScrollGesture", { x: 800, y: 400, xDistance, yDistance, speed, gestureSourceType: "mouse", preventFling: true }));
        if (!result || next.p95 < result.p95) result = next;
      }
      row[`${gesture} p50`] = Number(result.p50.toFixed(1));
      row[`${gesture} p95`] = Number(result.p95.toFixed(1));
      row[`${gesture} max`] = Number(result.max.toFixed(1));
      row[`${gesture} late`] = `${(result.late * 100).toFixed(1)}%`;
      expect(`${name}, ${gesture}: only ${result.frames} frames were seen`, result.frames > 30);
      expect(`${name}, ${gesture}: p95 ${result.p95.toFixed(1)} ms`, result.p95 <= FRAME_MS || REPORTED.has(gesture));
    }

    await page.evaluate("harness.viewport.scrollTo(harness.viewport.geometry.height / 2 + 7)");
    await page.settle();
    const [y, text] = await page.evaluate(topLine);
    let slowest = 0;
    for (const [what, change] of Object.entries(CHANGES)) {
      if (query.perFile === 50_000 && what.includes("fold")) continue;
      slowest = Math.max(slowest, await page.evaluate(`(async () => { const start = performance.now(); harness.setState(${change}); await new Promise((done) => requestAnimationFrame(() => setTimeout(done))); return performance.now() - start; })()`));
      await page.settle();
      const after = await page.evaluate(topLine);
      expect(`${name}: ${what} moved the top line by ${after[0] - y} px`, after[0] === y && after[1] === text);
    }
    row["slowest change ms"] = Math.round(slowest);

    // Select from the first line to the last with the keyboard, and copy.
    await page.evaluate("document.querySelector('.rv-scroller').focus()");
    await page.key("a", { modifiers: 2 });
    const same = await page.evaluate(`(() => {
      const start = performance.now();
      const data = new DataTransfer();
      document.querySelector(".rv-scroller").dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      const copied = data.getData("text/plain");
      const took = performance.now() - start;
      const side = ${JSON.stringify(query.layout ?? "")};
      const lines = harness.state.diff.files.flatMap((file) => file.hunks.flatMap((hunk) => hunk.lines)).filter((line) => side === "" || line.kind !== "deletion").map((line) => line.text);
      return [copied === lines.join("\\n"), took];
    })()`);
    expect(`${name}: copied text is not the diff's`, same[0]);
    row["copy all ms"] = Math.round(same[1]);
    await page.key("Escape");
    console.log(`${name}: ${JSON.stringify(row)}`);
  }
} finally {
  await page.close();
  await site.close();
}
console.log(`\n${cpus()[0].model}, load ${loadavg()[0].toFixed(1)}, processor slowed ${values.rate} times`);
for (const problem of problems) console.log(`FAIL ${problem}`);
if (problems.length > 0 && !values.report) process.exitCode = 1;
if (problems.length === 0) console.log("review window: fast enough");
