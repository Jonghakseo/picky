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
 * Exits 1 and lists every covered control when one is found. Chrome runs with
 * a throwaway profile and is killed by pid.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { extname, dirname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const webDir = dirname(dirname(fileURLToPath(import.meta.url)));
const siteDir = join(tmpdir(), "picky-web-hittest");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Screens to check. Sheets and menus are covered by their own screens, not underneath: `{ url, click }` opens one first
 * (a list of selectors is clicked in turn),
 * `type: [selector, text]` fills a field, `wait` gives a timed state (a demo notice) time to show, and `scope` checks only
 * the controls inside one element that covers the screen on purpose.
 */
const PAGES = [
  // The New Pickle sheet: group choices, and each folder's create, worktree and pin buttons.
  { url: "/?demo=1", click: ".app-topbar .list-new" },
  // Quick capture: its fields, the paperclip and microphone, the reminder chips, the custom time field and Add.
  { url: "/?demo=1", click: ['.app-topbar [aria-label="수신함에 넣기"]', '.capture-when .group-choice:last-child'], wait: 500, scope: ".capture-sheet" },
  "/?demo=1",
  "/?demo=1&state=offline",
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
  { url: "/room/s-archive?demo=1", touch: true, click: ".toolbar-icon[aria-haspopup]", wait: 400, scope: ".attach-menu" },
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

/** Runs in the page: returns the controls whose center is covered by something else. */
const probe = (scopeSelector) => `(() => {
  const describe = (el) => {
    if (!el) return "nothing";
    const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).join(".") : "";
    return el.tagName.toLowerCase() + cls;
  };
  // With a sheet open only its own controls count: the screen underneath is covered on purpose.
  const scope = ${scopeSelector ? `document.querySelector(${JSON.stringify(scopeSelector)})` : "null"} ?? document.querySelector('[role="dialog"]') ?? document;
  const controls = scope.querySelectorAll('button, a[href], input:not([type="hidden"]), textarea, select, [role="button"]');
  const covered = [];
  let checked = 0;
  for (const el of controls) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    checked += 1;
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === el || el.contains(hit))) continue;
    covered.push({ control: describe(el), label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40), coveredBy: describe(hit) });
  }
  // Code blocks: the first line's right end is text to select and the place a finger swipes a long line sideways.
  // The copy button's target sits just above it and must not reach over it.
  for (const pre of scope.querySelectorAll(".md pre")) {
    const rect = pre.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 16) continue;
    const x = rect.right - 8;
    const y = rect.top + 8;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    checked += 1;
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === pre || pre.contains(hit))) continue;
    covered.push({ control: "pre (first line, right end)", label: (pre.textContent || "").trim().slice(0, 40), coveredBy: describe(hit) });
  }
  return { checked, covered };
})()`;

async function buildSite() {
  rmSync(siteDir, { recursive: true, force: true });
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
    try {
      response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      response.end(readFileSync(file));
    } catch {
      response.writeHead(404).end("not found");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, port: server.address().port })));
}

function startChrome(profile) {
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "about:blank"]);
  return new Promise((done, fail) => {
    let log = "";
    const timer = setTimeout(() => fail(new Error(`Chrome did not report a DevTools port:\n${log}`)), 20_000);
    chrome.stderr.on("data", (chunk) => {
      log += chunk;
      const match = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (!match) return;
      clearTimeout(timer);
      done({ chrome, port: Number(match[1]) });
    });
  });
}

async function openTab(port) {
  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
  const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((done, fail) => socket.once("open", done).once("error", fail));
  let next = 1;
  const pending = new Map();
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    message.error ? entry.fail(new Error(message.error.message)) : entry.done(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      const id = next++;
      pending.set(id, { done, fail });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => socket.close() };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  await buildSite();
  const { server, port } = await serve();
  const profile = mkdtempSync(join(tmpdir(), "picky-web-hittest-profile."));
  const { chrome, port: debugPort } = await startChrome(profile);
  const tab = await openTab(debugPort);
  let failures = 0;
  try {
    await tab.send("Page.enable");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
    for (const entry of PAGES) {
      const { url: page, click, type, wait, scope, touch = false } = typeof entry === "string" ? { url: entry } : entry;
      await tab.send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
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
      if (wait) await sleep(wait);
      const result = await tab.send("Runtime.evaluate", { expression: probe(scope), returnByValue: true });
      const { checked, covered } = result.result.value;
      failures += covered.length;
      console.log(`${covered.length === 0 ? "ok  " : "FAIL"} ${page}${touch ? " (touch)" : ""}${click ? ` after ${click}` : ""}${type ? ` typing in ${type[0]}` : ""}  (${checked} controls)`);
      for (const item of covered) console.log(`     ${item.control} "${item.label}" is covered by ${item.coveredBy}`);
    }
  } finally {
    tab.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
    rmSync(siteDir, { recursive: true, force: true });
  }
  if (failures > 0) {
    console.error(`${failures} control(s) cannot be tapped at their center.`);
    process.exit(1);
  }
}

await main();
