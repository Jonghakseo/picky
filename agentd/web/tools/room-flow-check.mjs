#!/usr/bin/env node
/**
 * Room flows the unit tests cannot see, run through the real screens in demo mode with headless Chrome.
 *
 *   node web/tools/room-flow-check.mjs
 *
 * The demo's fake Mac is driven through `globalThis.__pickyDemo` (src/demo/demo-transport.ts `DemoControl`), so the
 * checks can do what a real Mac does on its own time: journal a reply while the phone has the room closed, answer a room's
 * snapshot late, answer a send late or refuse it.
 *
 * - Reading position (room/policy/read-position.ts): a room closed and opened again, a cold start that shows the saved
 *   copy first, and the wide layout moving between rooms all decide where to open only from the Mac's current snapshot.
 *   Before it nothing is decided or recorded; after it the new reply's first line is the target and is not recorded as
 *   read. A reader who scrolled before the snapshot came is left where they are.
 * - Sending bubble (room/policy/pending-send.ts): it shows the moment the text leaves, one bubble becomes one message, and
 *   a refused send takes the bubble away and gives the text back.
 *
 * Exits 1 and lists every failed expectation. Chrome runs with a throwaway profile and is killed by pid.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { extname, dirname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const webDir = dirname(dirname(fileURLToPath(import.meta.url)));
const siteDir = join(tmpdir(), "picky-web-room-flows");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PHONE = { width: 390, height: 600, deviceScaleFactor: 1, mobile: true, screenWidth: 390, screenHeight: 600 };
const DESKTOP = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: 720 };
const LEAD = 60;
const NEW_REPLY = `새 답 첫 줄\n\n${Array.from({ length: 60 }, (_, line) => `새 답 ${line + 2}번째 줄`).join("\n\n")}`;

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
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "page threw");
    return result.result.value;
  };
  return { send, evaluate, close: () => socket.close() };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Where the open room is and what it remembers for `roomId`. */
const ROOM_STATE = (roomId) => `(() => {
  const scroll = document.querySelector(".room-scroll");
  const marker = document.querySelector("[data-read-anchor]");
  const stored = JSON.parse(localStorage.getItem("picky.readPositions") ?? "{}")[${JSON.stringify(roomId)}];
  return {
    fromBottom: scroll ? Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) : null,
    scrollTop: scroll ? Math.round(scroll.scrollTop) : null,
    anchorText: marker?.nextElementSibling?.textContent?.slice(0, 20) ?? null,
    anchorTop: marker && scroll ? Math.round(marker.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : null,
    stored: stored?.m ?? null,
  };
})()`;

const TYPE_COMPOSER = (text) => `(() => {
  const el = document.querySelector(".composer-editor");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
})()`;

async function main() {
  await buildSite();
  const { server, port } = await serve();
  const profile = mkdtempSync(join(tmpdir(), "picky-web-room-flows-profile."));
  const { chrome, port: debugPort } = await startChrome(profile);
  const tab = await openTab(debugPort);
  const base = `http://127.0.0.1:${port}`;
  const failures = [];
  const expect = (label, ok, detail) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `  ${JSON.stringify(detail)}`}`);
    if (!ok) failures.push(label);
  };
  const go = async (path, viewport = PHONE) => {
    await tab.send("Emulation.setDeviceMetricsOverride", viewport);
    await tab.send("Page.navigate", { url: `${base}${path}` });
    await sleep(800);
  };
  const run = (script) => tab.evaluate(script);
  const control = (call) => run(`globalThis.__pickyDemo.control.${call}`);
  const openRow = async (roomId) => {
    await run(`document.querySelector('.room-row[data-room-id="${roomId}"]').click()`);
    await sleep(500);
  };
  const reset = async () => {
    await go("/?demo=1");
    await run(`localStorage.clear()`);
  };

  try {
    await tab.send("Page.enable");

    // 1. Closed and opened again on a phone.
    await reset();
    await go("/?demo=1");
    await openRow("s-archive");
    const first = await run(ROOM_STATE("s-archive"));
    expect("first open: at the end, and the end is remembered", first.fromBottom <= 28 && first.stored !== null, first);
    await run(`document.querySelector(".hdr-back").click()`);
    await sleep(300);
    await control(`appendQuietReply("s-archive", "n-reopen", ${JSON.stringify(NEW_REPLY)})`);
    await control("holdSnapshots()");
    await openRow("s-archive");
    const waiting = await run(ROOM_STATE("s-archive"));
    expect("reopened, no snapshot yet: nothing decided or recorded", waiting.anchorText === null && waiting.stored === first.stored, waiting);
    await control("releaseSnapshots()");
    await sleep(600);
    const reopened = await run(ROOM_STATE("s-archive"));
    expect(
      "reopened, snapshot in: the new reply's first line near the top, not recorded as read",
      reopened.anchorText?.startsWith("새 답 첫 줄") && Math.abs(reopened.anchorTop - LEAD) <= 4 && reopened.fromBottom > 28 && reopened.stored === first.stored,
      reopened,
    );

    // 2. A reader who scrolls before the snapshot arrives stays where they are.
    await run(`document.querySelector(".hdr-back").click()`);
    await sleep(300);
    await control(`appendQuietReply("s-archive", "n-scrolled", ${JSON.stringify(NEW_REPLY.replace("새 답", "또 새 답"))})`);
    await control("holdSnapshots()");
    await openRow("s-archive");
    await run(`(() => { const n = document.querySelector(".room-scroll"); n.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -400 })); n.scrollTop = 0; n.dispatchEvent(new Event("scroll")); })()`);
    await sleep(100);
    await control("releaseSnapshots()");
    await sleep(600);
    const scrolled = await run(ROOM_STATE("s-archive"));
    expect("scrolled before the snapshot: left at the top, nothing recorded", scrolled.scrollTop <= 2 && scrolled.stored === first.stored, scrolled);

    // 3. Cold start: the saved copy shows first, the snapshot decides.
    await reset();
    await go("/?demo=1");
    await openRow("s-archive");
    const before = await run(ROOM_STATE("s-archive"));
    await go("/room/s-archive?demo=1&state=slowSnapshots");
    await run(`(() => {
      const demo = globalThis.__pickyDemo;
      const saved = demo.control.sessionCopy("s-archive");
      demo.control.appendQuietReply("s-archive", "n-cold", ${JSON.stringify(NEW_REPLY)});
      demo.store.showSavedCopy({ loadSession: async () => ({ savedAt: Date.now() - 60000, session: saved }) });
    })()`);
    await sleep(400);
    const cold = await run(ROOM_STATE("s-archive"));
    const coldShown = await run(`document.querySelector(".room-scroll").textContent.includes("보관 플로우")`);
    expect("cold start, saved copy on screen: nothing decided or recorded", coldShown && cold.anchorText === null && cold.stored === before.stored, { ...cold, coldShown });
    await control("releaseSnapshots()");
    await sleep(600);
    const coldLive = await run(ROOM_STATE("s-archive"));
    expect(
      "cold start, snapshot in: the new reply's first line, not recorded as read",
      coldLive.anchorText?.startsWith("새 답 첫 줄") && coldLive.fromBottom > 28 && coldLive.stored === before.stored,
      coldLive,
    );

    // 4. The wide layout moving between rooms.
    await reset();
    await go("/room/s-archive?demo=1", DESKTOP);
    const wideFirst = await run(ROOM_STATE("s-archive"));
    await openRow("s-release");
    await control(`appendQuietReply("s-archive", "n-wide", ${JSON.stringify(NEW_REPLY)})`);
    await control("holdSnapshots()");
    await openRow("s-archive");
    const wideWaiting = await run(ROOM_STATE("s-archive"));
    expect("wide, back to a room, no snapshot yet: nothing decided or recorded", wideWaiting.anchorText === null && wideWaiting.stored === wideFirst.stored, wideWaiting);
    await control("releaseSnapshots()");
    await sleep(600);
    const wide = await run(ROOM_STATE("s-archive"));
    expect("wide, snapshot in: the new reply's first line, not recorded as read", wide.anchorText?.startsWith("새 답 첫 줄") && wide.stored === wideFirst.stored, wide);

    // 5. The sending bubble.
    await go("/room/s-release?demo=1");
    await control("holdSends()");
    await run(TYPE_COMPOSER("흐름 확인 메시지"));
    await sleep(100);
    await run(`document.querySelector(".send-main").click()`);
    await sleep(200);
    const sending = await run(`({ bubbles: [...document.querySelectorAll(".pending-send")].map((n) => n.textContent), draft: document.querySelector(".composer-editor").value })`);
    expect("sent: one sending bubble at once, the composer cleared", sending.bubbles.length === 1 && sending.bubbles[0].includes("흐름 확인 메시지") && sending.draft === "", sending);
    await control("settleSends(true)");
    await sleep(500);
    const delivered = await run(`({ pending: document.querySelectorAll(".pending-send").length, mine: [...document.querySelectorAll(".bubble--user")].filter((n) => n.textContent.includes("흐름 확인 메시지")).length })`);
    expect("delivered: the message once, no bubble left", delivered.pending === 0 && delivered.mine === 1, delivered);

    await control("holdSends()");
    await run(TYPE_COMPOSER("거절될 메시지"));
    await sleep(100);
    await run(`document.querySelector(".send-main").click()`);
    await sleep(200);
    await control("settleSends(false)");
    await sleep(400);
    const refused = await run(`({ pending: document.querySelectorAll(".pending-send").length, draft: document.querySelector(".composer-editor").value, note: document.querySelector(".composer-note.is-error")?.textContent ?? null })`);
    expect("refused: the bubble gone, the text back in the composer, the reason shown", refused.pending === 0 && refused.draft === "거절될 메시지" && refused.note !== null, refused);
  } finally {
    tab.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome may still be writing its profile; the temporary folder is cleaned up by the system.
    }
    rmSync(siteDir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    console.error(`${failures.length} room flow expectation(s) failed.`);
    process.exit(1);
  }
}

await main();
