#!/usr/bin/env node
/**
 * Keyboard and screen-reader structure check for the PWA in demo mode, at
 * desktop-browser size (1280x820) where people drive it with a keyboard.
 *
 *   node web/tools/keyboard-check.mjs
 *
 * Every sheet and menu must behave as a dialog: opening it from the keyboard
 * moves focus inside, Tab stays inside, Esc closes it (a sub-page first goes
 * back), and focus returns to the control that opened it (for a sheet a key
 * opens, ⌘K or ?, to whatever had focus). Each screen has
 * one main landmark and one h1. Real key events are dispatched through the
 * DevTools protocol, so a missing handler fails here the way it fails for a
 * person; `element.click()` alone would not notice.
 *
 * Exits 1 and lists every failed expectation. Chrome runs with a throwaway
 * profile and is killed by pid.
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
const siteDir = demo ? resolve(demo) : mkdtempSync(join(tmpdir(), "picky-web-keyboard-site-"));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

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

const KEY_CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37 };

async function main() {
  await buildSite();
  const { server, port } = await serve();
  let tab;
  const failures = [];
  const evaluate = async (expression) => (await tab.send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const press = async (key, { shift = false } = {}) => {
    const event = key === "k" ? { key, code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 4 }
      : key === "?" ? { key, code: "Slash", windowsVirtualKeyCode: 191, modifiers: 8 }
      : { key, code: key, windowsVirtualKeyCode: KEY_CODES[key], modifiers: shift ? 8 : 0 };
    const { modifiers } = event;
    await tab.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
    if (key === "Enter") await tab.send("Input.dispatchKeyEvent", { type: "char", text: "\r", key, modifiers });
    await tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    await sleep(300);
  };
  const open = async (path) => {
    await tab.send("Page.navigate", { url: `http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}demo=1` });
    await sleep(1200);
  };
  const expect = (label, ok, detail = "") => {
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || !detail ? "" : `  (${detail})`}`);
    if (!ok) failures.push(label);
  };
  const focusInside = (selector) => evaluate(`!!document.activeElement?.closest(${JSON.stringify(selector)})`);
  const focusIs = (selector) => evaluate(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`);
  const isOpen = (selector) => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);

  /** A shortcut should return focus to the previously focused control too. */
  const dialog = async (name, path, opener, selector, extra, prepare, key = "Enter") => {
    await open(path);
    if (prepare) await prepare();
    await evaluate(`document.querySelector(${JSON.stringify(opener)})?.focus()`);
    await press(key);
    expect(`${name}: opens with focus inside`, await focusInside(selector));
    for (let i = 0; i < 10; i += 1) await press("Tab");
    await press("Tab", { shift: true });
    expect(`${name}: Tab stays inside`, await focusInside(selector));
    if (extra) await extra();
    await press("Escape");
    expect(`${name}: Esc closes it`, !(await isOpen(selector)));
    expect(`${name}: focus returns to its control`, await focusIs(opener));
  };

  try {
    tab = await openCheckTab();
    await tab.send("Page.enable");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });

    await dialog("Pickle settings", "/room/s-archive", ".settings-chip", ".settings-menu", async () => {
      // A sub-page unmounts the focused row; Esc there goes back, not out.
      await evaluate(`document.querySelector('.settings-menu .settings-row')?.focus()`);
      await press("Enter");
      expect("Pickle settings: a sub-page keeps focus inside", await focusInside(".settings-menu"));
      await press("Escape");
      expect("Pickle settings: Esc on a sub-page goes back to the list", await isOpen(".settings-menu .settings-row.is-toggle"));
    });
    // The timing menu is only offered once there is something to send.
    await dialog("Send timing", "/room/s-archive", ".send-chevron", ".send-timing-menu", undefined, async () => {
      await evaluate(`document.querySelector('.room-composer textarea').focus()`);
      await tab.send("Input.insertText", { text: "later" });
      await sleep(200);
    });
    await dialog("Work panel", "/room/s-pipeline", ".hdr-work", ".work-sheet .sheet-panel", async () => {
      await evaluate(`document.querySelector('[role=tab][aria-selected=true]')?.focus()`);
      await press("ArrowRight");
      const selected = await evaluate(`document.activeElement?.getAttribute('aria-selected') === 'true' && document.activeElement.id === document.querySelector('[role=tabpanel]')?.getAttribute('aria-labelledby')`);
      expect("Work panel: arrow keys select the next tab and its panel follows", selected);
    });
    await dialog("Stop choice", "/room/s-pipeline", ".toolbar-icon.is-stop", ".stop-alert", async () => {
      // Checked after reopening: Return on the default control must not stop work.
    });
    await open("/room/s-pipeline");
    await evaluate(`document.querySelector('.toolbar-icon.is-stop')?.focus()`);
    await press("Enter");
    expect("Stop choice: focus starts on Cancel", await focusIs(".stop-alert-action.is-cancel"));
    await dialog("New Pickle", "/", ".list-new", ".sheet");
    await dialog("Quick capture", "/", '.app-topbar [aria-label="Add to Inbox"], .app-topbar [aria-label="수신함에 넣기"]', ".capture-sheet");
    await dialog("Tool history", "/room/s-release", ".activity-head", ".tool-sheet .sheet-panel", async () => {
      // A call is a sub-page: Esc there goes back to the list and to the row that opened it.
      await evaluate(`document.querySelector('.tool-sheet .tool-row')?.focus()`);
      await press("Enter");
      expect("Tool history: a call keeps focus inside", (await focusInside(".tool-sheet .sheet-panel")) && (await isOpen(".tool-sheet .tool-detail")));
      await press("Escape");
      expect("Tool history: Esc on a call goes back to the list and its row", (await isOpen(".tool-sheet .tool-row")) && (await focusIs(".tool-sheet .tool-row")));
    });

    await dialog("Quick switch (⌘K)", "/room/s-archive", ".settings-chip", ".quick-switch", undefined, undefined, "k");
    await dialog("Shortcut list (?)", "/room/s-archive", ".settings-chip", '.sheet[aria-labelledby="shortcut-help-title"]', undefined, undefined, "?");

    // The arrow comes in the turn the list is drawn: it moves in the list for good, and nothing sets the list back a frame later.
    await open("/room/s-release");
    await evaluate(`(() => {
      const editor = document.querySelector(".room-composer textarea");
      const chosen = () => document.querySelector(".slash-row.is-selected .slash-name")?.textContent ?? null;
      new MutationObserver((_, observer) => {
        if (document.querySelectorAll(".slash-row").length < 2) return;
        observer.disconnect();
        globalThis.listAtFirst = chosen();
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      }).observe(document.body, { childList: true, subtree: true });
      editor.focus();
    })()`);
    await tab.send("Input.insertText", { text: "@" });
    await sleep(1000);
    const list = await evaluate(`({
      first: globalThis.listAtFirst ?? null,
      rows: [...document.querySelectorAll(".slash-row .slash-name")].map((name) => name.textContent),
      chosen: document.querySelector(".slash-row.is-selected .slash-name")?.textContent ?? null,
    })`);
    expect("Composer list: an arrow pressed as it appears keeps the second row", list.rows.length > 1 && list.first === list.rows[0] && list.chosen === list.rows[1], JSON.stringify(list));

    for (const path of ["/", "/room/s-archive", "/settings", "/?state=unpaired"]) {
      const structure = await (async () => {
        await open(path);
        return evaluate(`({ main: document.querySelectorAll('main').length, h1: document.querySelectorAll('h1:not(.msgs h1)').length })`);
      })();
      expect(`${path}: one main landmark and one h1`, structure.main === 1 && structure.h1 === 1, JSON.stringify(structure));
    }
  } finally {
    server.close();
    await tab?.close();
    if (!demo) rmSync(siteDir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    console.error(`${failures.length} keyboard expectation(s) failed.`);
    process.exit(1);
  }
}

await main();
