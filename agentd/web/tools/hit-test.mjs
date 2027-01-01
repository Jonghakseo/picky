#!/usr/bin/env node
/**
 * Tap-target check for the PWA in demo mode at iPhone size (390x844).
 *
 *   node web/tools/hit-test.mjs
 *
 * For every visible interactive element (button, link, input, textarea,
 * select, role=button) on each screen below, the element that receives a tap
 * at its center must be the element itself or something inside it. A
 * transparent layer on top (for example an enlarged hit area drawn by a
 * parent's ::after) passes every screenshot review but swallows real taps;
 * programmatic `element.click()` in other tools never notices it.
 *
 * Code blocks get the same check at the right end of their first line, which the
 * copy button above them once covered.
 *
 * A point that a list has scrolled out of sight is no tap target and is left out, as a point outside the screen is: the
 * header or the composer drawn there is not a layer over the control. Without this the main room failed for some
 * minutes after every midnight, when one more date line moved a Task's name half under the header.
 *
 * A scene with `edges` also taps each control just inside its four edges and 21pt above and below its center (a 44pt
 * tall target), and walks the row between neighbouring controls: each point must reach the control drawn there, the two
 * stand at least 8pt apart, the handover from one target to the next falls well inside that gap, and neither target
 * reaches past it under the other. A center-only tap missed the attachment chip's "Original" and remove targets sitting
 * 5pt apart with the remove target reaching under "Original".
 *
 * Exits 1 and lists every covered control when one is found. Chrome runs with
 * a throwaway profile and is killed by pid.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { extname, dirname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { openCheckTab } from "./check-chrome.mjs";

const webDir = dirname(dirname(fileURLToPath(import.meta.url)));
// Pre-push owns its shared demo. Standalone runs own a private directory.
const demo = process.argv[2] === "--demo-dir" && process.argv[3];
const siteDir = demo ? resolve(demo) : mkdtempSync(join(tmpdir(), "picky-web-hittest-site-"));

/**
 * Screens to check. Sheets and menus are covered by their own screens, not underneath: `{ url, click }` opens one first
 * (a list of selectors is clicked in turn),
 * `type: [selector, text]` fills a field, `eval` runs a script (awaited) in the page, `wait` gives a timed state (a demo
 * notice) time to show, `scope` checks only the controls inside one element that covers the screen on purpose, and
 * `require` names what the scene must draw (a scene whose subject is missing would pass with nothing checked).
 * `openedAt` gives the moment the demo counts its times back from (fixtures.ts), for this scene only: an expression the
 * page works out, because the page draws its dates in its own time zone, which is not this process's on every machine
 * (check-chrome.mjs). `scrolled` says that the scene is there for a control whose center a list has scrolled out of sight.
 */

/** A large photo the phone shrinks, so its chip offers "Original" (plan decision 17). */
const ATTACH_LARGE_PHOTO = `(async () => {
  const canvas = new OffscreenCanvas(4000, 3000);
  const context = canvas.getContext("2d");
  for (let i = 0; i < 400; i += 1) { context.fillStyle = "hsl(" + ((i * 47) % 360) + " 70% 50%)"; context.fillRect((i * 97) % 4000, (i * 61) % 3000, 180, 120); }
  const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
  const input = document.querySelector(".composer input[type=file]:not([capture])");
  const transfer = new DataTransfer();
  transfer.items.add(new File([jpeg], "photo.jpeg", { type: "image/jpeg" }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
})()`;
/** Where the demo keeps the moment it first opened in this tab (`demoOpenedAt` in src/demo/fixtures.ts). */
const DEMO_CLOCK = "picky-demo-opened-at";
const PAGES = [
  // The New Pickle sheet: group choices, and each folder's create, worktree and pin buttons.
  { url: "/?demo=1", click: ".app-topbar .list-new" },
  // Quick capture: its fields, the paperclip and microphone, the reminder chips, the custom time field and Add.
  { url: "/?demo=1", click: ['.app-topbar [aria-label="수신함에 넣기"]', '.capture-when .group-choice:last-child'], wait: 500, scope: ".capture-sheet" },
  "/?demo=1",
  // The connection chip, which shows after a second, in the list's and a room's top bar; then its details.
  { url: "/?demo=1&state=offline", wait: 1200, require: [".connection-chip"] },
  { url: "/room/s-archive?demo=1&state=unreachable", wait: 1200, require: [".connection-chip"] },
  { url: "/?demo=1&state=unreachable", eval: `new Promise((done) => setTimeout(() => done(document.querySelector(".connection-chip").click()), 1200))`, wait: 300, scope: ".connection-sheet", require: [".primary-button"] },
  // The notification card above the list, and its Home Screen variant on iOS Safari.
  "/?demo=1&state=pushPrompt",
  "/?demo=1&state=ios",
  "/?demo=1&state=unpaired",
  "/settings?demo=1",
  "/room/s-archive?demo=1",
  "/room/s-webhook?demo=1",
  "/room/s-deploy?demo=1",
  "/room/s-docs?demo=1",
  "/room/s-queue-migration?demo=1",
  "/room/s-release?demo=1",
  "/room/main?demo=1",
  // A diagram the phone cannot draw: its source block and copy button.
  "/room/s-i18n?demo=1",
  // Room navigation: the search field with its clear button and the "needs answer" chip, and the notice another room's
  // question puts above an open room.
  { url: "/?demo=1", type: [".list-search-input", "정리"] },
  // The notice floats over the room on purpose, like the archive undo toast: only its own controls are checked.
  { url: "/room/s-archive?demo=1&state=attention", wait: 1300, scope: ".attention-notice" },
  // A touch screen (`pointer: coarse`): the code block's bar is the copy button's 44pt target, and the code below is free.
  { url: "/room/s-archive?demo=1", touch: true },
  // The tool history sheet: its rows, then one call with its file link and the copy buttons of its input and output.
  { url: "/room/s-release?demo=1", click: ".activity-head", wait: 400, scope: ".tool-sheet .sheet-panel" },
  { url: "/room/s-release?demo=1", click: [".activity-head", ".tool-sheet .tool-row"], wait: 400, scope: ".tool-sheet .sheet-panel" },
  // What another app shared: the rooms to pick and cancel; and the attach menu a touch screen opens.
  { url: "/share?id=demo-share&demo=1&state=share", wait: 500 },
  // A share whose origin was not confirmed: Discard and Continue first, then the rooms.
  { url: "/share?id=demo-share&demo=1&state=shareUnverified", wait: 500 },
  { url: "/share?id=demo-share&demo=1&state=shareUnverifiedLong", wait: 500 },
  { url: "/share?id=demo-share&demo=1&state=shareUnverified", click: ".share-continue", wait: 400 },
  // The pairing screen of a phone revoked because nobody used it.
  "/?demo=1&state=inactiveRevoked",
  // The "can't reach your Mac" screen of a phone never paired here.
  "/?demo=1&state=neverReached",
  { url: "/room/s-archive?demo=1", touch: true, click: ".toolbar-icon[aria-haspopup]", wait: 400, scope: ".attach-menu" },
  // A photo the phone shrank: its chip's "Original" and remove buttons, tapped at their edges as well as their centers.
  { url: "/room/s-release?demo=1", eval: ATTACH_LARGE_PHOTO, wait: 3000, scope: ".composer-attachments", edges: true, require: [".attachment-original"] },
  // The same photo whose upload failed: "Original", "Try again" and remove side by side.
  {
    url: "/room/s-release?demo=1",
    eval: `globalThis.__pickyDemo.control.failUploads(true); ${ATTACH_LARGE_PHOTO}`,
    wait: 3000,
    scope: ".composer-attachments",
    edges: true,
    require: [".attachment-original", ".attachment-retry"],
  },
  // Three minutes after midnight the last messages are of two days: one more date line, and a Task's name half under the header.
  { url: "/room/main?demo=1", openedAt: "new Date().setHours(0, 3, 0, 0)", scrolled: true },
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/** Runs in the page: returns the controls whose center (and with `edges`, edge) is covered by something else. */
const probe = (scopeSelector, edges = false, require = [], scrolled = false) => `(() => {
  const describe = (el) => {
    if (!el) return "nothing";
    const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).join(".") : "";
    return el.tagName.toLowerCase() + cls;
  };
  // With a sheet open only its own controls count: the screen underneath is covered on purpose.
  const scope = ${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : "null"} ?? document.querySelector('[role="dialog"]') ?? document;
  const controls = scope.querySelectorAll('button, a[href], input:not([type="hidden"]), textarea, select, [role="button"]');
  // Whether a list that scrolls has moved this point of the element out of its own box. What is fixed to the screen moves with no list.
  const scrolledAway = (el, x, y) => {
    for (let node = el; node.parentElement; node = node.parentElement) {
      if (getComputedStyle(node).position === "fixed") return false;
      const box = node.parentElement;
      const style = getComputedStyle(box);
      const rect = box.getBoundingClientRect();
      const top = rect.top + box.clientTop;
      const left = rect.left + box.clientLeft;
      if (/auto|scroll/.test(style.overflowY) && box.scrollHeight > box.clientHeight && (y < top || y >= top + box.clientHeight)) return true;
      if (/auto|scroll/.test(style.overflowX) && box.scrollWidth > box.clientWidth && (x < left || x >= left + box.clientWidth)) return true;
    }
    return false;
  };
  const covered = [];
  let checked = 0;
  let pairs = 0;
  let away = 0;
  for (const el of controls) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    if (scrolledAway(el, x, y)) { away += 1; continue; }
    checked += 1;
    const label = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40);
    const hit = document.elementFromPoint(x, y);
    if (!(hit && (hit === el || el.contains(hit)))) covered.push({ control: describe(el), label, coveredBy: describe(hit) });
    if (!${edges}) continue;
    const points = [
      ["left edge", rect.left + 1, y], ["right edge", rect.right - 1, y], ["top edge", x, rect.top + 1], ["bottom edge", x, rect.bottom - 1],
      ["21pt above the center", x, y - 21], ["21pt below the center", x, y + 21],
    ];
    for (const [where, px, py] of points) {
      if (scrolledAway(el, px, py)) continue;
      checked += 1;
      const edgeHit = document.elementFromPoint(px, py);
      if (edgeHit && (edgeHit === el || el.contains(edgeHit))) continue;
      covered.push({ control: describe(el) + " (" + where + ")", label, coveredBy: describe(edgeHit) });
    }
  }
  if (${edges}) {
    // Neighbours on one row: walking from one to the next, the target changes hands once, inside a gap of at least
    // MIN_GAP and away from both edges, and neither target reaches past that point when the other one is out of the way
    // (a z-index that hides an overlap still lets a finger's contact patch land on the wrong one).
    const MIN_GAP = 8;
    const visible = [...controls].filter((el) => el.getBoundingClientRect().width >= 4);
    const ownerAt = (px, y, a, b) => { const hit = document.elementFromPoint(px, y); return a.contains(hit) ? "a" : b.contains(hit) ? "b" : "-"; };
    for (let index = 0; index + 1 < visible.length; index += 1) {
      const elA = visible[index];
      const elB = visible[index + 1];
      const a = elA.getBoundingClientRect();
      const b = elB.getBoundingClientRect();
      if (Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 4 || b.left < a.right) continue;
      const y = (a.top + a.bottom) / 2;
      pairs += 1;
      let handover;
      let order = "";
      for (let px = Math.ceil(a.left) + 1; px < b.right - 1; px += 1) {
        const owner = ownerAt(px, y, elA, elB);
        if (owner !== order.at(-1)) order += owner;
        if (owner === "b" && handover === undefined) handover = px;
      }
      const gap = b.left - a.right;
      const margin = gap / 4;
      let crossing = "";
      if (handover !== undefined) {
        elA.style.pointerEvents = "none";
        for (let px = Math.ceil(a.left) + 1; px < handover - 1; px += 1) if (ownerAt(px, y, elA, elB) === "b") { crossing = "the second reaches " + px; break; }
        elA.style.pointerEvents = "";
        elB.style.pointerEvents = "none";
        for (let px = handover + 1; px < b.right - 1; px += 1) if (ownerAt(px, y, elA, elB) === "a") { crossing = "the first reaches " + px; break; }
        elB.style.pointerEvents = "";
      }
      checked += 1;
      const clean = /^a-?b$/.test(order) && handover !== undefined && gap >= MIN_GAP && handover >= a.right + margin && handover <= b.left - margin && !crossing;
      if (!clean) covered.push({ control: describe(elA) + " | " + describe(elB), label: "targets (" + order + ", handover at " + handover + ", gap " + Math.round(a.right) + "-" + Math.round(b.left) + (crossing ? ", " + crossing : "") + ")", coveredBy: "the neighbour" });
    }
  }
  // Code blocks: the first line's right end is text to select and the place a finger swipes a long line sideways.
  // The copy button's target sits just above it and must not reach over it.
  for (const pre of scope.querySelectorAll(".md pre")) {
    const rect = pre.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 16) continue;
    const x = rect.right - 8;
    const y = rect.top + 8;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || scrolledAway(pre, x, y)) continue;
    checked += 1;
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === pre || pre.contains(hit))) continue;
    covered.push({ control: "pre (first line, right end)", label: (pre.textContent || "").trim().slice(0, 40), coveredBy: describe(hit) });
  }
  const missing = ${JSON.stringify(require)}.filter((selector) => !scope.querySelector(selector));
  if (missing.length > 0) covered.push({ control: "scene", label: "not drawn: " + missing.join(", "), coveredBy: "nothing" });
  if (${edges} && pairs === 0) covered.push({ control: "scene", label: "no neighbouring controls to check", coveredBy: "nothing" });
  if (${scrolled} && away === 0) covered.push({ control: "scene", label: "no control is scrolled half out of sight", coveredBy: "nothing" });
  return { checked, covered };
})()`;

async function buildSite() {
  if (demo) return;
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(webDir, "build.mjs"), "--demo", "--out", siteDir], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`web build failed (${code})`))));
  });
}

function serve() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    let file = resolve(siteDir, "." + normalize(path));
    if (!file.startsWith(siteDir) || extname(file) === "") file = join(siteDir, "index.html");
    let body;
    try {
      body = readFileSync(file);
    } catch {
      // Read before the head is written: a missing file answered 200 first, then threw on the second head and ended the check.
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, port: server.address().port })));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  await buildSite();
  const { server, port } = await serve();
  let tab;
  let failures = 0;
  try {
    tab = await openCheckTab();
    await tab.send("Page.enable");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
    for (const entry of PAGES) {
      const { url: page, click, type, eval: script, wait, scope, touch = false, edges = false, require = [], openedAt, scrolled = false } = typeof entry === "string" ? { url: entry } : entry;
      await tab.send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
      // The scenes before it opened this site, so the tab's storage is the demo's.
      const clock = openedAt && (await tab.send("Runtime.evaluate", { expression: `(() => { const kept = sessionStorage.getItem(${JSON.stringify(DEMO_CLOCK)}); sessionStorage.setItem(${JSON.stringify(DEMO_CLOCK)}, String(${openedAt})); return kept; })()`, returnByValue: true }));
      await tab.send("Page.navigate", { url: `http://127.0.0.1:${port}${page}` });
      await sleep(800);
      if (touch) {
        // The touch rules must really apply, or this entry checks the mouse layout a second time.
        const coarse = await tab.send("Runtime.evaluate", {
          expression: `({ coarse: matchMedia("(pointer: coarse)").matches, copy: [...document.querySelectorAll(".md-code-copy")].map((el) => Math.round(el.getBoundingClientRect().height)) })`,
          returnByValue: true,
        });
        const { coarse: isCoarse, copy } = coarse.result.value;
        const ok = isCoarse && copy.length > 0 && copy.every((height) => height >= 44);
        if (!ok) failures += 1;
        console.log(`${ok ? "ok  " : "FAIL"} ${page} as a touch screen: pointer coarse ${isCoarse}, copy button heights ${copy.join(", ")}`);
      }
      for (const selector of click === undefined ? [] : [].concat(click)) {
        await tab.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})?.click()` });
        await sleep(400);
      }
      if (type) {
        const [selector, text] = type;
        // Preact listens for input events: set the value natively and dispatch one.
        await tab.send("Runtime.evaluate", {
          expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
            el.dispatchEvent(new Event("input", { bubbles: true })); })()`,
        });
        await sleep(300);
      }
      if (script) await tab.send("Runtime.evaluate", { expression: script, awaitPromise: true });
      if (wait) await sleep(wait);
      const result = await tab.send("Runtime.evaluate", { expression: probe(scope, edges, require, scrolled), returnByValue: true });
      if (clock) await tab.send("Runtime.evaluate", { expression: clock.result.value === null ? `sessionStorage.removeItem(${JSON.stringify(DEMO_CLOCK)})` : `sessionStorage.setItem(${JSON.stringify(DEMO_CLOCK)}, ${JSON.stringify(clock.result.value)})` });
      const { checked, covered } = result.result.value;
      failures += covered.length;
      console.log(`${covered.length === 0 ? "ok  " : "FAIL"} ${page}${touch ? " (touch)" : ""}${click ? ` after ${click}` : ""}${type ? ` typing in ${type[0]}` : ""}${edges ? " at edges" : ""}${scrolled ? " just after midnight" : ""}  (${checked} controls)`);
      for (const item of covered) console.log(`     ${item.control} "${item.label}" is covered by ${item.coveredBy}`);
    }
  } finally {
    server.close();
    await tab?.close();
    if (!demo) rmSync(siteDir, { recursive: true, force: true });
  }
  if (failures > 0) {
    console.error(`${failures} control(s) cannot be tapped at their center.`);
    process.exit(1);
  }
}

await main();
