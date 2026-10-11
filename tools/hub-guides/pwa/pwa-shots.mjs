#!/usr/bin/env node
// Captures the production remote PWA in its built-in `?demo=1` fixture mode
// (no gateway, no Mac connection) with a throwaway headless Chrome profile.
// CDP plumbing follows agentd/web/tools/hit-test.mjs.
//   node tools/hub-guides/pwa/pwa-shots.mjs <web-build-dir> <out-dir>  (copied from the README promo renderer)
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(resolve("agentd/package.json"));
const WebSocket = require("ws");
const [siteDir, outDir] = process.argv.slice(2).map((p) => resolve(p));
// PWA_LANG=en captures the English UI. The demo fixtures are Korean-only, so
// PWA_MAP (JSON {korean: english}) rewrites their visible text after load.
// PWA_DUMP=1 prints the remaining Hangul text nodes instead of capturing.
const LANG = process.env.PWA_LANG === "en" ? "en-US" : "ko-KR";
const MAP = process.env.PWA_MAP ? JSON.parse(readFileSync(process.env.PWA_MAP, "utf8")) : null;
const DUMP = process.env.PWA_DUMP === "1";
const TRANSLATE = (map) => `(() => {
  const map = ${JSON.stringify(map)};
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    let text = node.nodeValue;
    if (!/[\uAC00-\uD7A3]/.test(text)) continue;
    const trimmed = text.trim();
    if (map[trimmed] !== undefined) { node.nodeValue = text.replace(trimmed, map[trimmed]); continue; }
    for (const key of keys) if (text.includes(key)) text = text.split(key).join(map[key]);
    node.nodeValue = text;
  }
  for (const el of document.querySelectorAll("[placeholder]")) {
    const v = el.getAttribute("placeholder"); if (map[v] !== undefined) el.setAttribute("placeholder", map[v]);
  }
})()`;
const DUMP_SCRIPT = `(() => {
  const out = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) { const t = walker.currentNode.nodeValue.trim(); if (/[\uAC00-\uD7A3]/.test(t)) out.add(t); }
  for (const el of document.querySelectorAll("[placeholder]")) { const v = el.getAttribute("placeholder"); if (/[\uAC00-\uD7A3]/.test(v)) out.add(v); }
  return [...out];
})()`;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const SHOTS = [
  ["pwa-rooms", "/?demo=1"],
  ["pwa-room-webhook", "/room/s-webhook?demo=1"],
  ["pwa-room-release", "/room/s-release?demo=1"],
  ["pwa-room-deploy", "/room/s-deploy?demo=1"],
  ["pwa-room-pipeline", "/room/s-pipeline?demo=1"],
  ["pwa-main", "/room/main?demo=1"],
];
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer((req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  let file = resolve(siteDir, "." + normalize(path));
  if (!file.startsWith(siteDir) || extname(file) === "") file = join(siteDir, "index.html");
  try { res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" }); res.end(readFileSync(file)); }
  catch { res.writeHead(404).end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const profile = mkdtempSync(join(tmpdir(), "picky-guide-chrome-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
  "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars", `--lang=${LANG}`, `--accept-lang=${LANG}`, "about:blank"]);
const debugPort = await new Promise((done, fail) => {
  let log = "";
  const timer = setTimeout(() => fail(new Error("no DevTools port")), 20_000);
  chrome.stderr.on("data", (c) => { log += c; const m = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) { clearTimeout(timer); done(Number(m[1])); } });
});
const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
await new Promise((d, f) => socket.once("open", d).once("error", f));
let next = 1; const pending = new Map();
socket.on("message", (data) => { const m = JSON.parse(data.toString()); const e = pending.get(m.id); if (!e) return; pending.delete(m.id); m.error ? e.fail(new Error(m.error.message)) : e.done(m.result); });
const send = (method, params = {}) => new Promise((done, fail) => { const id = next++; pending.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });

try {
  await send("Page.enable");
  // iPhone 18 Pro: 402×874 points at 3x. PhoneFrame adds the staged
  // 62-point status bar and 34-point home indicator outside this viewport.
  await send("Emulation.setDeviceMetricsOverride", { width: 402, height: 778, deviceScaleFactor: 3, mobile: true, screenWidth: 402, screenHeight: 874 });
  await send("Emulation.setLocaleOverride", { locale: LANG }).catch(() => {});
  for (const scheme of DUMP ? ["dark"] : ["dark", "light"]) {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    for (const [name, path] of SHOTS) {
      await send("Page.navigate", { url: `http://127.0.0.1:${port}${path}` });
      await sleep(1500);
      const ready = await send("Runtime.evaluate", { expression: "Boolean(document.querySelector('#app')?.children.length)", returnByValue: true });
      if (!ready.result.value) throw new Error(`PWA did not render at ${path}; check the web build and its asset URLs`);
      if (DUMP) {
        const r = await send("Runtime.evaluate", { expression: DUMP_SCRIPT, returnByValue: true });
        console.log(JSON.stringify({ page: name, strings: r.result.value }));
        continue;
      }
      if (MAP) { await send("Runtime.evaluate", { expression: TRANSLATE(MAP) }); await sleep(150); }
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const out = join(outDir, `${name}-${scheme}.png`);
      writeFileSync(out, Buffer.from(shot.data, "base64"));
      console.log(out);
    }
  }
} finally {
  socket.close();
  chrome.kill("SIGTERM");
  server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

process.exit(0);
