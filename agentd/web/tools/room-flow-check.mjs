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
 *   copy first, a cold start whose markdown renderer arrives after the snapshot, a cold start from the copy kept in
 *   IndexedDB (only the reply written meanwhile travels), and the wide
 *   layout moving between rooms all decide where to open only from the Mac's current snapshot.
 *   Before it nothing is decided or recorded; after it the new reply's first line is the target and is not recorded as
 *   read. A reader who scrolled before the snapshot came is left where they are.
 * - Sending bubble (room/policy/pending-send.ts): it shows the moment the text leaves, one bubble becomes one message, and
 *   a refused send takes the bubble away and gives the text back.
 * - Editing a waiting message with files added: scheduled-edit-flow.mjs.
 * - Losing and regaining the connection, without anything moving: connection-flow.mjs.
 * - Tool history (room/ToolHistorySheet.tsx): an activity summary and the presence row open the sheet, a call's output that
 *   holds HTML reads as characters, a long one says it was cut, nothing of it is left in localStorage or the caches, an
 *   older gateway keeps the count grid, and the wide layout uses the work panel's drawer.
 * - A computer's browser (app/shortcuts.ts, screens/KeyboardSheets.tsx, App.tsx `WideRoom`, room/DiffFiles.tsx): ⌘K finds
 *   a room and opens it, `/` and `?` leave a field's typing alone, a file opens beside the room with the conversation
 *   still there and Esc closes it, the work panel and the preview take turns, and the diff's files fold and jump.
 *   Keys go through the browser's input pipeline (`Input.dispatchKeyEvent`), as a person's would.
 * - The phone's back (app/history-layers.ts): a sheet or menu is one history entry, back closes it and keeps the room, a
 *   call opened in the tool list closes before the list, a sheet closed by Esc or ✕ takes its entry with it, a reload
 *   leaves no empty entry, and the wide layout adds none. `history.back()` is the browser's own.
 * - Quick capture (screens/InboxAddSheet.tsx): title required, a refusal keeps the text, an added item's absolute time, a
 *   lost answer added again staying one item, the draft kept across closing, a share filling the sheet without adding, the
 *   Mac away, an older gateway, the shortcut.
 * - A share from another app (screens/ShareScreen.tsx): what was shared is shown, the search narrows the rooms, picking
 *   one fills its composer with the text and the files as chips without sending, cancel deletes it, and an unpaired phone
 *   is told why. Sharing out: the reply's Share button exists only where the browser has a share sheet.
 * - Pairing that waits for the Mac (screens/PairScreen.tsx): a right code shows the Mac's number and waits; the demo Mac's
 *   Decline, no answer and a Cancel on the phone each bring the form back empty with the reason, Connect opens the rooms,
 *   and a reload while waiting starts over with nothing of the wait kept.
 * - Locking remote access (screens/SettingsScreen.tsx, screens/RemoteLockedScreen.tsx): one confirmation, the phone itself goes
 *   to the lock screen with nothing else drawn, a launch while locked draws no saved conversation, and turning it back on
 *   carries on with the draft.
 * - Comfort options (plan decisions 17, 20, 28): a share whose origin was not confirmed asks Continue or Discard first and
 *   never joins a draft without asking; a shrunk photo's Original sends its own bytes, not over 20 MB; inbox and alarm push
 *   switches, hidden for an older gateway; Android alone gets the line about Chrome's spam warning; the pairing screen of a
 *   phone revoked for inactivity says why.
 * - Code loaded on first use that does not arrive (ui/lazy.tsx, blocked with `Network.setBlockedURLs`): a sheet closes and
 *   the room says so, the next tap opens it; a screen shows "Try again", which loads it; without the markdown renderer a
 *   reply reads as its plain text.
 * - Paths cut from their start (New Pickle sheet, tool history, the diff's file list): the characters read in the path's
 *   order (the first one left of the last), a short or Korean one shows whole, and a long one hides its start, not its end.
 * - Questions (room/bubbles/QuestionBubble.tsx): inline markdown only, a chip for a step left empty, one retry at a time, a
 *   taken answer locks the form until the Mac closes the question, typing survives leaving at once, an answered one opened
 *   again says what was asked. Day dividers (room/MessageList.tsx) are headings and stand between turns.
 * - Images that load late (room/image-hold.ts): tall screenshots, one of them gone from the Mac, arrive after the room is on
 *   screen, together or one by one. What was being read stays where it was (opened at the new reply, scrolled up, the
 *   Picky room), the end stays the end, and nothing changes size while a finger or a scroll is moving the room. Each with and without the browser's
 *   own scroll anchoring, which iOS has only from Safari 27.
 * - Dictation (room/composer/Composer.tsx `VoiceRow`): the recording timer counts in a room that is not working.
 *
 * Exits 1 and lists every failed expectation. Chrome runs with a throwaway profile and is killed by pid.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { extname, dirname, join, normalize, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { openCheckTab } from "./check-chrome.mjs";
import { checkConnectionFlow } from "./connection-flow.mjs";
import { checkScheduledEdits } from "./scheduled-edit-flow.mjs";

const webDir = dirname(dirname(fileURLToPath(import.meta.url)));
// Pre-push owns its shared demo. Standalone runs own a private directory.
const demo = process.argv[2] === "--demo-dir" && process.argv[3];
const siteDir = demo ? resolve(demo) : mkdtempSync(join(tmpdir(), "picky-web-room-flows-site-"));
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
  if (demo) return;
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(webDir, "build.mjs"), "--demo", "--out", siteDir], { stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`web build failed (${code})`))));
  });
}

/** While set, requests for the markdown renderer's chunk wait here until `releaseMarkdown` answers them. */
let heldMarkdown;
function holdMarkdown() {
  heldMarkdown = [];
}
function releaseMarkdown() {
  const waiting = heldMarkdown ?? [];
  heldMarkdown = undefined;
  for (const answer of waiting) answer();
}

/** While set, `/late/<width>x<height>-<name>.svg` waits here until `releaseImages` or `releaseImage` answers; a name with "gone" is a 404. */
let heldImages;
function holdImages() {
  heldImages = [];
}
function releaseImages() {
  const waiting = heldImages ?? [];
  heldImages = undefined;
  for (const { answer } of waiting) answer();
  return waiting.length;
}
/** Answers one held image and keeps the others waiting; false when the page has not asked for it. */
function releaseImage(name) {
  const index = heldImages.findIndex(({ path }) => path === `/late/${name}.svg`);
  if (index < 0) return false;
  heldImages.splice(index, 1)[0].answer();
  return true;
}
function answerImage(path, response) {
  const [, width, height] = /(\d+)x(\d+)/.exec(path);
  if (path.includes("gone")) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
  response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#4a6fa5"/></svg>`);
}

function serve() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (path.startsWith("/late/")) {
      if (heldImages) heldImages.push({ path, answer: () => answerImage(path, response) });
      else answerImage(path, response);
      return;
    }
    if (heldMarkdown && path.includes("/markdown-render-")) {
      heldMarkdown.push(() => server.emit("request", request, response));
      return;
    }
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

/** A real key press: `{ key, code, keyCode, meta, ctrl, alt, shift, text }`. */
async function pressKey(tab, key) {
  const modifiers = (key.alt ? 1 : 0) | (key.ctrl ? 2 : 0) | (key.meta ? 4 : 0) | (key.shift ? 8 : 0);
  const base = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers };
  await tab.send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...base, ...(key.text ? { text: key.text } : {}) });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

const CMD_K = { key: "k", code: "KeyK", keyCode: 75, meta: true };
const SLASH = { key: "/", code: "Slash", keyCode: 191, text: "/" };
const QUESTION = { key: "?", code: "Slash", keyCode: 191, shift: true, text: "?" };
const ESCAPE = { key: "Escape", code: "Escape", keyCode: 27 };
const DOWN = { key: "ArrowDown", code: "ArrowDown", keyCode: 40 };
const ENTER = { key: "Enter", code: "Enter", keyCode: 13, text: "\r" };
const WIDE_1440 = { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 900 };
const NARROW_WIDE = { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false, screenWidth: 1100, screenHeight: 800 };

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

const TYPE_FIELD = (selector, text) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
})()`;

async function main() {
  await buildSite();
  const { server, port } = await serve();
  let tab;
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
    tab = await openCheckTab();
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

    // 3a. Cold start whose markdown renderer arrives after the snapshot (room/markdown/Markdown.tsx): the room waits for
    //     it, then opens at the new reply, and stays there when the bubbles grow.
    await reset();
    await go("/?demo=1");
    await openRow("s-archive");
    const beforeLate = await run(ROOM_STATE("s-archive"));
    await tab.send("Network.enable");
    await tab.send("Network.setCacheDisabled", { cacheDisabled: true });
    holdMarkdown();
    await tab.send("Page.navigate", { url: `${base}/room/s-archive?demo=1&state=slowSnapshots` });
    await sleep(500);
    await control(`appendQuietReply("s-archive", "n-late-md", ${JSON.stringify(NEW_REPLY)})`);
    await control("releaseSnapshots()");
    await sleep(200);
    const lateWaiting = await run(`({ ...${ROOM_STATE("s-archive")}, plain: document.querySelectorAll(".room-scroll .md-plain").length })`);
    releaseMarkdown();
    await sleep(800);
    const lateRendered = await run(`({ ...${ROOM_STATE("s-archive")}, plain: document.querySelectorAll(".room-scroll .md-plain").length })`);
    await tab.send("Network.setCacheDisabled", { cacheDisabled: false });
    await tab.send("Network.disable");
    expect("late markdown, snapshot in: plain text, nothing decided or recorded", lateWaiting.plain > 0 && lateWaiting.anchorText === null && lateWaiting.stored === beforeLate.stored, lateWaiting);
    expect(
      "late markdown, renderer in: the new reply's first line near the top, not recorded as read",
      lateRendered.plain === 0 && lateRendered.anchorText?.startsWith("새 답 첫 줄") && Math.abs(lateRendered.anchorTop - LEAD) <= 4 && lateRendered.fromBottom > 28 && lateRendered.stored === beforeLate.stored,
      lateRendered,
    );

    // 3b. Cold start from the copy kept on the device (app/offline-cache.ts, real IndexedDB): the room is read back, the
    //     opening names what it holds (`room.open.known`), and only the reply the Mac wrote meanwhile travels.
    await reset();
    await run(`new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-rooms"); drop.onsuccess = drop.onerror = drop.onblocked = done; })`);
    await go("/?demo=1");
    await openRow("s-archive");
    const onDevice = await run(`(async () => {
      const demo = globalThis.__pickyDemo;
      const session = demo.store.runtime("s-archive").value.session;
      await demo.openOfflineCache().saveSession({ roomId: "s-archive", deviceId: "demo-device", savedAt: Date.now(), session });
      return { stored: ${ROOM_STATE("s-archive")}.stored, messages: session.messages.length };
    })()`);
    await go("/?demo=1");
    await run(`(() => {
      const demo = globalThis.__pickyDemo;
      const cache = demo.openOfflineCache();
      demo.store.showSavedCopy({ loadSession: (id) => cache.loadSession(id) });
      demo.control.appendQuietReply("s-archive", "n-device", ${JSON.stringify(NEW_REPLY)});
    })()`);
    await openRow("s-archive");
    await sleep(600);
    const fromDevice = await run(ROOM_STATE("s-archive"));
    const travelled = await run(`({
      log: globalThis.__pickyDemo.control.snapshotLog().filter((entry) => entry.roomId === "s-archive"),
      savedAt: globalThis.__pickyDemo.store.runtime("s-archive").value.savedAt ?? null,
      messages: globalThis.__pickyDemo.store.runtime("s-archive").value.session?.messages.length ?? 0,
    })`);
    expect(
      "cold start from the device's copy: only the new reply travels",
      travelled.log.length === 1 && travelled.log[0].messages === 1 && travelled.log[0].kept === onDevice.messages && travelled.messages === onDevice.messages + 1 && travelled.savedAt === null,
      { onDevice, travelled },
    );
    expect(
      "cold start from the device's copy: the new reply's first line, not recorded as read",
      fromDevice.anchorText?.startsWith("새 답 첫 줄") && fromDevice.fromBottom > 28 && fromDevice.stored === onDevice.stored,
      fromDevice,
    );
    await run(`new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-rooms"); drop.onsuccess = drop.onerror = drop.onblocked = done; })`);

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

    // 5b. Replying to a message (room/policy/reply.ts): a tapped agent bubble's "답장" puts its words above the field, the
    // send carries them, and the sent bubble shows the quote above it.
    await reset();
    await go("/room/s-release?demo=1");
    await run(`[...document.querySelectorAll(".bubble--agent")].at(-1).click()`);
    await sleep(150);
    await run(`[...document.querySelectorAll(".bubble-actions.is-open .bubble-action")].find((n) => n.textContent === "답장").click()`);
    await sleep(150);
    const chip = await run(`({ chip: document.querySelector(".composer-reply-text")?.textContent ?? null, focused: document.activeElement?.classList.contains("composer-editor") === true })`);
    expect("reply: the quoted words above the field, the field focused", chip.chip !== null && chip.chip.length > 0 && chip.focused, chip);
    await run(TYPE_COMPOSER("답장 흐름 확인"));
    await sleep(100);
    await run(`document.querySelector(".send-main").click()`);
    await sleep(600);
    const replied = await run(`({ chip: document.querySelector(".composer-reply") !== null, quote: document.querySelector(".reply-quote-text")?.textContent ?? null, mine: [...document.querySelectorAll(".bubble--user")].some((n) => n.textContent.includes("답장 흐름 확인")) })`);
    expect("reply sent: the chip gone, the quote above the sent bubble", !replied.chip && replied.mine && replied.quote === chip.chip, replied);

    // 5c. Editing a waiting message with files added.
    await reset();
    await checkScheduledEdits({ go, run, control, expect, sleep, type: TYPE_COMPOSER, wide: DESKTOP });

    // 6. The tool history sheet (room/ToolHistorySheet.tsx).
    await reset();
    await go("/room/s-release?demo=1");
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(700);
    const listed = await run(`({
      dialog: !!document.querySelector(".tool-sheet [role=dialog]"),
      rows: [...document.querySelectorAll(".tool-sheet .tool-row")].map((row) => row.querySelector(".tool-row-title").textContent),
      grid: !!document.querySelector(".activity-grid"),
    })`);
    expect("activity summary: the block's calls in a sheet, no count grid", listed.dialog && listed.rows.length === 8 && listed.rows[0] === "CHANGELOG.md" && !listed.grid, listed);
    await run(`[...document.querySelectorAll(".tool-sheet .tool-row")][3].click()`);
    await sleep(400);
    const detail = await run(`(() => {
      const sheet = document.querySelector(".tool-sheet");
      const output = [...sheet.querySelectorAll(".tool-section")].at(-1)?.querySelector("code")?.textContent ?? "";
      return { input: sheet.querySelector(".tool-section code")?.textContent ?? "", output, markup: sheet.querySelectorAll("script, b, h1, head, body").length };
    })()`);
    expect(
      "a call's detail: input and output as plain text, HTML and <script> shown as characters",
      detail.input === "cat build/reports/preview.html" && detail.output.includes('<script>alert("') && detail.output.includes("<b>") && detail.markup === 0,
      detail,
    );
    await run(`document.querySelector(".tool-sheet .tool-back").click()`);
    await sleep(200);
    await run(`[...document.querySelectorAll(".tool-sheet .tool-row")][6].click()`);
    await sleep(400);
    const cut = await run(`({ truncated: !!document.querySelector(".tool-sheet .tool-note.is-truncated"), copy: !!document.querySelector(".tool-sheet .md-code-copy") })`);
    expect("a long output: cut, with the note that the Mac has all of it, and a copy button", cut.truncated && cut.copy, cut);
    // Esc on a call goes back to the list, and again closes the sheet.
    for (let press = 0; press < 2; press += 1) {
      await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await sleep(200);
    }
    const stored = await run(`(async () => {
      const keys = Object.keys(localStorage).map((key) => localStorage.getItem(key)).join(" ");
      const cached = await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((request) => request.url).join(" ")));
      const databases = (await indexedDB.databases?.()) ?? [];
      return { closed: !document.querySelector(".tool-sheet"), local: keys.includes("alert(") || keys.includes("testSection"), cached: cached.join(" ").includes("toolDetail"), databases: databases.map((db) => db.name) };
    })()`);
    expect("closed: the sheet is gone and no tool text is in localStorage or the caches", stored.closed && !stored.local && !stored.cached, stored);

    // A room an earlier build saved (`picky-offline`) moves to the copy's own database without its tools' previews, even
    // while an older tab of the app still holds the earlier database open.
    const upgraded = await run(`(async () => {
      await new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-offline"); drop.onsuccess = drop.onerror = drop.onblocked = done; });
      await new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-rooms"); drop.onsuccess = drop.onerror = drop.onblocked = done; });
      await new Promise((done, fail) => {
        const open = indexedDB.open("picky-offline", 2);
        open.onupgradeneeded = () => {
          const db = open.result;
          db.createObjectStore("state");
          db.createObjectStore("sessions", { keyPath: "roomId" }).createIndex("savedAt", "savedAt");
        };
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("sessions", "readwrite");
          tx.objectStore("sessions").put({ roomId: "p-old", deviceId: "demo-device", savedAt: 1, session: { id: "p-old", messages: [], tools: [{ toolCallId: "t1", name: "bash", status: "succeeded", argsPreview: "old-secret-args", resultPreview: "old-secret-output" }] } });
          // Left open, as an older tab of the app would hold it: moving the room must not hang the app.
          tx.oncomplete = () => { globalThis.__heldOldDb = db; done(); };
          tx.onerror = () => fail(tx.error);
        };
        open.onerror = () => fail(open.error);
      });
      const saved = await Promise.race([
        globalThis.__pickyDemo.openOfflineCache().loadSession("p-old"),
        new Promise((done) => setTimeout(() => done("hung"), 3000)),
      ]);
      globalThis.__heldOldDb.close();
      // A newer tab's upgrade is not held up by this one: the app lets its connection go.
      const newer = await Promise.race([
        new Promise((done) => {
          const open = indexedDB.open("picky-rooms", 99);
          open.onblocked = () => done("blocked");
          open.onsuccess = () => { open.result.close(); done("opened"); };
          open.onerror = () => done("error");
        }),
        new Promise((done) => setTimeout(() => done("hung"), 3000)),
      ]);
      await new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-offline"); drop.onsuccess = drop.onerror = drop.onblocked = done; });
      await new Promise((done) => { const drop = indexedDB.deleteDatabase("picky-rooms"); drop.onsuccess = drop.onerror = drop.onblocked = done; });
      return { moved: saved !== "hung", tools: JSON.stringify(saved === "hung" ? null : saved?.session.tools ?? null), newer };
    })()`);
    expect("an older tab holding the earlier copy: the room still moves, not hung", upgraded.moved, upgraded);
    expect("an earlier build's saved room: tool previews removed as it moves, names kept", upgraded.tools.includes('"name":"bash"') && !upgraded.tools.includes("old-secret"), upgraded);
    expect("a newer tab's upgrade: this tab lets the saved copy go", upgraded.newer === "opened", upgraded);

    // The running request: the presence row opens the same sheet, its elapsed time always shown.
    await go("/room/s-archive?demo=1");
    const presence = await run(`(() => { const row = document.querySelector(".presence--opens"); return row ? { tag: row.tagName, elapsed: getComputedStyle(row.querySelector(".presence-elapsed")).opacity } : null; })()`);
    expect("running: the presence row is a button and shows its elapsed time", presence?.tag === "BUTTON" && presence.elapsed === "1", presence);
    await run(`document.querySelector(".presence--opens").click()`);
    await sleep(2200);
    const turn = await run(`({ rows: document.querySelectorAll(".tool-sheet .tool-row").length, running: document.querySelectorAll(".tool-sheet .tool-row-running").length })`);
    expect("running: the current request's calls, the running one marked", turn.rows === 4 && turn.running === 1, turn);

    // An older gateway: the summary folds out its count grid as before, and no sheet opens.
    await go("/room/s-release?demo=1&state=oldGateway");
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(500);
    const old = await run(`({ grid: !!document.querySelector(".activity-grid"), sheet: !!document.querySelector(".tool-sheet"), presence: document.querySelector(".presence--opens") !== null })`);
    expect("older gateway: the count grid, no sheet", old.grid && !old.sheet && !old.presence, old);

    // The wide layout: the work panel's drawer.
    await go("/room/s-release?demo=1", DESKTOP);
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(700);
    const drawer = await run(`(() => { const panel = document.querySelector(".tool-sheet .sheet-panel"); const box = panel?.getBoundingClientRect(); return box ? { width: Math.round(box.width), right: Math.round(box.right), height: Math.round(box.height) } : null; })()`);
    expect("wide: the sheet is the drawer on the right", Math.abs((drawer?.width ?? 0) - 360) <= 1 && drawer.right === DESKTOP.width && drawer.height === DESKTOP.height, drawer);

    // 7. A computer's browser: the quick switcher.
    await reset();
    await go("/room/s-release?demo=1", DESKTOP);
    await pressKey(tab, CMD_K);
    await sleep(500);
    const palette = await run(`({ open: !!document.querySelector(".quick-switch"), focused: document.activeElement?.classList.contains("list-search-input") ?? false, rows: document.querySelectorAll(".qs-row").length })`);
    expect("⌘K: the quick switcher opens with its field focused and every room listed", palette.open && palette.focused && palette.rows >= 10, palette);
    await run(TYPE_FIELD(".quick-switch .list-search-input", "정리"));
    await sleep(150);
    const found = await run(`[...document.querySelectorAll(".qs-row")].map((row) => row.querySelector(".row-title").textContent + (row.querySelector(".row-archived") ? " (archived)" : ""))`);
    expect(
      "quick switcher: the list's search, archived matches last and marked",
      found.length >= 2 && !found[0].endsWith("(archived)") && found.at(-1) === "문구 카탈로그 정리 (archived)",
      found,
    );
    await run(TYPE_FIELD(".quick-switch .list-search-input", "배포"));
    await sleep(150);
    await pressKey(tab, DOWN);
    await pressKey(tab, { ...DOWN, key: "ArrowUp", code: "ArrowUp", keyCode: 38 });
    await pressKey(tab, ENTER);
    await sleep(500);
    const switched = await run(`({ path: location.pathname, open: !!document.querySelector(".quick-switch"), title: document.querySelector(".room-title, .hdr-title")?.textContent ?? "" })`);
    expect("quick switcher: Enter opens the chosen room and closes", switched.path === "/room/s-deploy" && !switched.open, switched);
    await pressKey(tab, CMD_K);
    await sleep(300);
    await pressKey(tab, ESCAPE);
    await sleep(200);
    const escaped = await run(`({ path: location.pathname, open: !!document.querySelector(".quick-switch") })`);
    expect("quick switcher: Esc closes it where it was", escaped.path === "/room/s-deploy" && !escaped.open, escaped);

    // `/` and `?` type into a field; outside one they move to the composer and show the shortcut list.
    await run(`document.querySelector(".composer-editor").focus()`);
    await pressKey(tab, SLASH);
    await pressKey(tab, QUESTION);
    await sleep(200);
    const typed = await run(`({ value: document.querySelector(".composer-editor").value, help: !!document.querySelector("#shortcut-help-title"), switcher: !!document.querySelector(".quick-switch") })`);
    expect("typing / and ? in the composer: the characters, no shortcut", typed.value.startsWith("/?") && !typed.help && !typed.switcher, typed);
    await run(TYPE_COMPOSER(""));
    await run(`document.activeElement.blur()`);
    await pressKey(tab, QUESTION);
    await sleep(500);
    const help = await run(`({ help: !!document.querySelector("#shortcut-help-title"), keys: [...document.querySelectorAll(".shortcut-help kbd")].map((key) => key.textContent) })`);
    expect("? outside a field: the shortcut list, with ⌘K and ⌥↑", help.help && help.keys.includes("⌘K") && help.keys.some((key) => key.includes("⌥↑")), help);
    await pressKey(tab, ESCAPE);
    await sleep(200);
    await run(`document.activeElement.blur()`);
    await pressKey(tab, SLASH);
    await sleep(150);
    const slash = await run(`({ focused: document.activeElement?.classList.contains("composer-editor") ?? false, value: document.querySelector(".composer-editor").value })`);
    expect("/ outside a field: into the composer, the slash not typed", slash.focused && slash.value === "", slash);
    // The browser keeps its own shortcuts: ⌘N, ⌘W, ⌘L reach it unprevented.
    const kept = await run(`(() => {
      const seen = [];
      const watch = (event) => seen.push(event.key + ":" + event.defaultPrevented);
      addEventListener("keydown", watch);
      for (const key of ["n", "w", "t", "l", "f"]) dispatchEvent(new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true }));
      removeEventListener("keydown", watch);
      return seen;
    })()`);
    expect("browser shortcuts: never prevented", kept.every((entry) => entry.endsWith(":false")), kept);

    // Single-key shortcuts turned off in settings (WCAG 2.1.4): / and ? do nothing, ⌘K still works, the list says so.
    await go("/settings?demo=1", DESKTOP);
    await run(`[...document.querySelectorAll(".settings-row")].find((row) => row.getAttribute("aria-pressed") === "true").click()`);
    await sleep(200);
    await go("/room/s-release?demo=1", DESKTOP);
    await run(`document.activeElement.blur()`);
    await pressKey(tab, SLASH);
    await pressKey(tab, QUESTION);
    await sleep(300);
    const singleOff = await run(`({ focused: document.activeElement?.classList.contains("composer-editor") ?? false, help: !!document.querySelector("#shortcut-help-title") })`);
    expect("single-key shortcuts off: / and ? do nothing", !singleOff.focused && !singleOff.help, singleOff);
    await pressKey(tab, CMD_K);
    await sleep(400);
    const chordOn = await run(`!!document.querySelector(".quick-switch")`);
    await pressKey(tab, ESCAPE);
    await sleep(200);
    await go("/settings?demo=1", DESKTOP);
    await run(`[...document.querySelectorAll(".settings-row")].find((row) => row.textContent.includes("단축키 보기")).click()`);
    await sleep(500);
    const offRows = await run(`[...document.querySelectorAll(".shortcut-help dd")].map((row) => row.textContent)`);
    expect("single-key shortcuts off: ⌘K still opens, and the list from settings marks / and ? off", chordOn && offRows.filter((row) => row.includes("꺼짐")).length === 2, { chordOn, offRows });
    await pressKey(tab, ESCAPE);
    await run(`[...document.querySelectorAll(".settings-row")].find((row) => row.getAttribute("aria-pressed") === "false").click()`);
    await sleep(200);

    // The hover strip: clicking Copy and moving the pointer away leaves the conversation below where it was.
    await go("/room/s-release?demo=1", DESKTOP);
    const hoverAt = await run(`(() => {
      const unit = [...document.querySelectorAll(".bubble-unit")].find((node) => node.querySelector(".bubble--agent") && node.querySelector(".bubble-action"));
      unit.dataset.flowCheck = "1";
      const box = unit.getBoundingClientRect();
      return { x: Math.round(box.left + 40), y: Math.round(box.top + box.height / 2) };
    })()`);
    const BELOW = `(() => { const unit = document.querySelector("[data-flow-check]"); const next = unit.parentElement.nextElementSibling ?? unit.nextElementSibling; return Math.round((next ?? unit).getBoundingClientRect().top); })()`;
    const belowBefore = await run(BELOW);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hoverAt.x, y: hoverAt.y });
    await sleep(150);
    const copyAt = await run(`(() => { const box = document.querySelector("[data-flow-check] .bubble-action").getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), floating: getComputedStyle(document.querySelector("[data-flow-check] .bubble-actions")).position }; })()`);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: copyAt.x, y: copyAt.y });
    await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x: copyAt.x, y: copyAt.y, button: "left", clickCount: 1 });
    await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: copyAt.x, y: copyAt.y, button: "left", clickCount: 1 });
    await sleep(100);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: DESKTOP.width - 20, y: DESKTOP.height - 200 });
    await sleep(200);
    const after = await run(`({ below: ${BELOW}, focusInside: !!document.activeElement?.closest("[data-flow-check]"), position: getComputedStyle(document.querySelector("[data-flow-check] .bubble-actions")).position })`);
    expect(
      "hover strip: Copy clicked and the pointer gone, it stays floating and nothing below moves",
      copyAt.floating === "absolute" && after.below === belowBefore && after.position === "absolute",
      { belowBefore, copyAt, after },
    );

    // The phone must let a reader inspect small print, not just show a phone-width copy.
    await go("/preview?room=s-webhook&path=/Users/you/Pickles/picky/shot.png&demo=1");
    const picture = () => run(`(() => {
      const img = document.querySelector('.viewer-stage > img');
      const save = document.querySelector('a[download]');
      const rect = img.getBoundingClientRect();
      return { width: rect.width, left: rect.left, original: img.naturalWidth,
        save: save?.download === 'shot.png' && save.href === img.src };
    })()`);
    const fitted = await picture();
    expect("phone: fit wide screenshot and offer its original file", fitted.width === PHONE.width && fitted.original > fitted.width && fitted.save, fitted);
    const touch = (type, ...xs) => tab.send("Input.dispatchTouchEvent", {
      type, touchPoints: xs.map((x, id) => ({ x, y: 300, id })),
    });
    const doubleTap = async () => {
      for (let i = 0; i < 2; i++) {
        await touch("touchStart", 195);
        await touch("touchEnd");
      }
      await sleep(100);
    };
    await doubleTap();
    const native = await picture();
    expect("double tap: original resolution", native.width === fitted.original, native);
    await touch("touchStart", 195);
    await touch("touchMove", 90);
    await touch("touchEnd");
    const moved = await picture();
    expect("drag: see the right side", moved.left < native.left, moved);
    await doubleTap();
    const restored = await picture();
    expect("double tap: back to fit", restored.width === fitted.width && restored.left === fitted.left, restored);
    await touch("touchStart", 150, 240);
    await touch("touchMove", 105, 285);
    await touch("touchEnd");
    const pinched = await picture();
    expect("pinch: enlarge the image, not the page", Math.abs(pinched.width - 2 * fitted.width) < 1, pinched);

    // 8. A file preview beside the room from 1200px.
    await go("/room/s-release?demo=1", DESKTOP);
    await run(`[...document.querySelectorAll(".bubble--agent .md-file-link")].find((link) => link.textContent.includes("release-0.9.3")).click()`);
    await sleep(600);
    const beside = await run(`(() => {
      const room = document.querySelector(".room-view")?.getBoundingClientRect();
      const pane = document.querySelector(".wide-preview")?.getBoundingClientRect();
      return { path: location.pathname, room: room ? Math.round(room.width) : 0, pane: pane ? Math.round(pane.width) : 0, messages: document.querySelectorAll(".room-view .bubble").length };
    })()`);
    expect("1280: the file opens beside the room and the conversation stays", beside.path === "/preview" && beside.room >= 400 && beside.pane >= 400 && beside.messages > 0, beside);
    await run(`document.activeElement.blur()`);
    await pressKey(tab, ESCAPE);
    await sleep(400);
    const closed = await run(`({ path: location.pathname, pane: !!document.querySelector(".wide-preview"), room: !!document.querySelector(".room-view") })`);
    expect("Esc: the preview closes back to the room", closed.path === "/room/s-release" && !closed.pane && closed.room, closed);
    // ✕ gives focus back to the link that opened it.
    await run(`[...document.querySelectorAll(".bubble--agent .md-file-link")].find((link) => link.textContent.includes("release-0.9.3")).focus()`);
    await pressKey(tab, ENTER);
    await sleep(500);
    await run(`document.querySelector(".wide-preview .preview-close").click()`);
    await sleep(400);
    const refocused = await run(`({ path: location.pathname, link: document.activeElement?.classList.contains("md-file-link") ?? false })`);
    expect("✕: the preview closes and focus is back on the link", refocused.path === "/room/s-release" && refocused.link, refocused);
    // The browser's back closes it too, and the work panel and the preview take turns.
    await run(`[...document.querySelectorAll(".bubble--agent .md-file-link")].find((link) => link.textContent.includes("release-0.9.3")).click()`);
    await sleep(500);
    await run(`history.back()`);
    await sleep(500);
    const back = await run(`({ path: location.pathname, pane: !!document.querySelector(".wide-preview") })`);
    expect("browser back: the preview closes back to the room", back.path === "/room/s-release" && !back.pane, back);
    await run(`document.querySelector(".hdr-work").click()`);
    await sleep(500);
    await run(`[...document.querySelectorAll(".bubble--agent .md-file-link")].find((link) => link.textContent.includes("release-0.9.3")).click()`);
    await sleep(500);
    const turns = await run(`({ pane: !!document.querySelector(".wide-preview"), drawer: !!document.querySelector(".work-sheet") })`);
    expect("a file opened with the work panel open: the preview takes the side, the panel closes", turns.pane && !turns.drawer, turns);
    await run(`document.querySelector(".hdr-work").click()`);
    await sleep(500);
    const turnsBack = await run(`({ path: location.pathname, pane: !!document.querySelector(".wide-preview"), drawer: !!document.querySelector(".work-sheet") })`);
    expect("the work panel opened with a preview open: the panel takes the side, the preview closes", !turnsBack.pane && turnsBack.drawer && turnsBack.path === "/room/s-release", turnsBack);
    await go("/room/s-release?demo=1", NARROW_WIDE);
    await run(`[...document.querySelectorAll(".bubble--agent .md-file-link")].find((link) => link.textContent.includes("release-0.9.3")).click()`);
    await sleep(500);
    const narrow = await run(`({ path: location.pathname, pane: !!document.querySelector(".wide-preview"), room: !!document.querySelector(".room-view") })`);
    expect("1100: the preview takes the room's place", narrow.path === "/preview" && !narrow.pane && !narrow.room, narrow);

    // 9. The diff: files fold, the list jumps, a folded file draws no lines.
    await go("/room/s-release?demo=1", WIDE_1440);
    await run(`document.querySelector(".hdr-work").click()`);
    await sleep(500);
    await run(`document.querySelector("#work-tab-changes").click()`);
    await sleep(400);
    await run(`document.querySelector(".panel-list > .panel-tabs .panel-tab:nth-child(2)").click()`);
    await sleep(500);
    const DIFF_STATE = `(() => [...document.querySelectorAll(".diff-file")].map((file) => ({
      path: file.querySelector(".panel-row-title").textContent,
      open: file.querySelector(".diff-file-toggle").getAttribute("aria-expanded") === "true",
      lines: file.querySelectorAll(".diff-line").length,
    })))()`;
    const files = await run(DIFF_STATE);
    const byPath = Object.fromEntries(files.map((file) => [file.path, file]));
    expect(
      "diff: small files open, the lockfile and the files past the budget folded, drawing no lines",
      byPath["agentd/src/queue/schedule.ts"]?.open && byPath["agentd/src/queue/schedule.ts"].lines > 0 &&
        !byPath["pnpm-lock.yaml"]?.open && byPath["pnpm-lock.yaml"].lines === 0 &&
        !byPath["CHANGELOG.md"]?.open && byPath["CHANGELOG.md"].lines === 0 &&
        !byPath["agentd/src/queue/replay.test.ts"]?.open,
      files,
    );
    const drawerWidth = await run(`Math.round(document.querySelector(".work-sheet .sheet-panel").getBoundingClientRect().width)`);
    expect("1440: the drawer opens wider by default", Math.abs(drawerWidth - 440) <= 1, drawerWidth);
    // A press on the resize handle without a move saves nothing: the 1440 default stays, and a narrower window gets its own.
    const handleAt = await run(`(() => { const box = document.querySelector(".work-sheet .drawer-resize").getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()`);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handleAt.x, y: handleAt.y });
    await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x: handleAt.x, y: handleAt.y, button: "left", clickCount: 1 });
    await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: handleAt.x, y: handleAt.y, button: "left", clickCount: 1 });
    await sleep(200);
    const pressed = await run(`({ stored: localStorage.getItem("picky.drawerWidth"), width: Math.round(document.querySelector(".work-sheet .sheet-panel").getBoundingClientRect().width) })`);
    await tab.send("Emulation.setDeviceMetricsOverride", DESKTOP);
    await sleep(300);
    const narrowed = await run(`Math.round(document.querySelector(".work-sheet .sheet-panel").getBoundingClientRect().width)`);
    expect("drawer handle pressed without a move: nothing saved, 1280 gets its 360 default", pressed.stored === null && Math.abs(pressed.width - 440) <= 1 && Math.abs(narrowed - 360) <= 1, { pressed, narrowed });
    await tab.send("Emulation.setDeviceMetricsOverride", WIDE_1440);
    await sleep(300);
    const dragFrom = await run(`(() => { const box = document.querySelector(".work-sheet .drawer-resize").getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()`);
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragFrom.x, y: dragFrom.y });
    await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragFrom.x, y: dragFrom.y, button: "left", clickCount: 1 });
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragFrom.x - 60, y: dragFrom.y, button: "left", buttons: 1 });
    await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragFrom.x - 100, y: dragFrom.y, button: "left", buttons: 1 });
    await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragFrom.x - 100, y: dragFrom.y, button: "left", clickCount: 1 });
    await sleep(300);
    const dragged = await run(`({ stored: localStorage.getItem("picky.drawerWidth"), width: Math.round(document.querySelector(".work-sheet .sheet-panel").getBoundingClientRect().width) })`);
    expect("drawer handle dragged: the new width is drawn and saved", dragged.stored !== null && Math.abs(Number(dragged.stored) - 540) <= 2 && Math.abs(dragged.width - Number(dragged.stored)) <= 2, dragged);
    await run(`localStorage.removeItem("picky.drawerWidth")`);
    await run(`[...document.querySelectorAll(".diff-index-row")].find((row) => row.textContent.includes("pnpm-lock.yaml")).click()`);
    await sleep(400);
    const jumped = await run(`(() => {
      const head = [...document.querySelectorAll(".diff-file")].find((file) => file.querySelector(".panel-row-title").textContent === "pnpm-lock.yaml");
      const body = document.querySelector(".work-sheet .sheet-body").getBoundingClientRect();
      return { open: head.querySelector(".diff-file-toggle").getAttribute("aria-expanded"), lines: head.querySelectorAll(".diff-line").length, offset: Math.round(head.getBoundingClientRect().top - body.top) };
    })()`);
    expect("diff file list: jumps to the file and opens it", jumped.open === "true" && jumped.lines > 0 && Math.abs(jumped.offset) <= 2, jumped);
    await run(`[...document.querySelectorAll(".diff-file")][0].querySelector(".diff-file-toggle").click()`);
    await sleep(200);
    const folded = await run(DIFF_STATE);
    expect("diff: folding a file takes its lines away", !folded[0].open && folded[0].lines === 0, folded[0]);

    // 10. The phone's back with a sheet open (app/history-layers.ts): real `history.back()`, as Android's back button does.
    const BACK_STATE = `(() => ({
      path: location.pathname,
      layer: history.state?.pickyLayer ?? 0,
      length: history.length,
      menu: !!document.querySelector(".room-menu"),
      tools: !!document.querySelector(".tool-sheet [role=dialog]"),
      call: !!document.querySelector(".tool-sheet .tool-back"),
      room: !!document.querySelector(".room-view"),
    }))()`;
    const historyBack = async () => {
      await run(`history.back()`);
      await sleep(500);
    };
    await reset();
    await go("/?demo=1");
    await openRow("s-release");
    const roomEntry = await run(BACK_STATE);
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(500);
    const menuOpen = await run(BACK_STATE);
    expect("back: a menu opened on the phone is one history entry", menuOpen.menu && menuOpen.layer === 1 && menuOpen.length === roomEntry.length + 1, { roomEntry, menuOpen });
    await historyBack();
    const menuBack = await run(BACK_STATE);
    expect("back: closes the menu and stays in the room", !menuBack.menu && menuBack.room && menuBack.path === "/room/s-release" && menuBack.layer === 0, menuBack);
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(500);
    await pressKey(tab, ESCAPE);
    await sleep(500);
    const escClosed = await run(BACK_STATE);
    expect("back: a menu closed with Esc takes its entry with it", !escClosed.menu && escClosed.layer === 0 && escClosed.path === "/room/s-release", escClosed);
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(700);
    await run(`[...document.querySelectorAll(".tool-sheet .tool-row")][3].click()`);
    await sleep(500);
    const nested = await run(BACK_STATE);
    expect("back: a call opened in the tool list is a second entry", nested.tools && nested.call && nested.layer === 2, nested);
    await historyBack();
    const callBack = await run(BACK_STATE);
    expect("back: the call closes first, the list stays", callBack.tools && !callBack.call && callBack.layer === 1 && callBack.path === "/room/s-release", callBack);
    await historyBack();
    const toolsBack = await run(BACK_STATE);
    expect("back: then the list closes, still in the room", !toolsBack.tools && toolsBack.room && toolsBack.layer === 0 && toolsBack.path === "/room/s-release", toolsBack);
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(700);
    await run(`[...document.querySelectorAll(".tool-sheet .tool-row")][3].click()`);
    await sleep(400);
    await run(`document.querySelector(".tool-sheet .sheet-close:not(.tool-back)").click()`);
    await sleep(600);
    const closedTogether = await run(BACK_STATE);
    expect("back: the sheet's ✕ over an open call leaves no entry behind", !closedTogether.tools && closedTogether.layer === 0 && closedTogether.path === "/room/s-release", closedTogether);
    await historyBack();
    const leftRoom = await run(BACK_STATE);
    expect("back: after sheets closed by themselves, one back leaves the room", leftRoom.path === "/", leftRoom);
    await openRow("s-release");
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(500);
    await tab.send("Page.reload");
    await sleep(1_200);
    const reloaded = await run(BACK_STATE);
    expect("back: a reload with a menu open leaves no empty sheet entry", !reloaded.menu && reloaded.layer === 0 && reloaded.path === "/room/s-release", reloaded);
    await historyBack();
    const afterReload = await run(BACK_STATE);
    expect("back: after the reload one back leaves the room", afterReload.path === "/", afterReload);
    await go("/room/s-release?demo=1", DESKTOP);
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(500);
    const wideMenu = await run(BACK_STATE);
    expect("back: the wide layout's menu adds no entry", wideMenu.menu && wideMenu.layer === 0, wideMenu);

    // 11. A share from another app (screens/ShareScreen.tsx), seeded as the service worker keeps it.
    await reset();
    await go("/share?id=demo-share&demo=1&state=share");
    await sleep(600);
    const shareScreen = await run(`({
      text: document.querySelector(".share-text")?.textContent ?? "",
      files: document.querySelectorAll(".share-file").length,
      rows: [...document.querySelectorAll(".share-room")].map((row) => row.dataset.roomId),
    })`);
    expect("share: the text, the link and both files are shown, the Picky room first", shareScreen.text.includes("이 글 읽고") && shareScreen.text.includes("https://developer.mozilla.org") && shareScreen.files === 2 && shareScreen.rows[0] === "main", shareScreen);
    await run(TYPE_FIELD(".share-screen .list-search-input", "릴리즈"));
    await sleep(200);
    const shareSearch = await run(`[...document.querySelectorAll(".share-room")].map((row) => row.dataset.roomId)`);
    expect("share: the room list's search narrows the rooms", shareSearch.length >= 1 && shareSearch.length < shareScreen.rows.length, shareSearch);
    const sendsBefore = await control("sendsMade()");
    await run(`document.querySelector(".share-room").click()`);
    await sleep(900);
    const placed = await run(`(async () => ({
      path: location.pathname,
      draft: document.querySelector(".composer-editor")?.value ?? "",
      chips: document.querySelectorAll(".composer-attachments .attachment-chip").length,
      files: document.querySelectorAll(".composer-attachments .attachment-chip.is-file").length,
      kept: (await (await caches.open("picky-share-v1")).keys()).length,
    }))()`);
    const sendsAfter = await control("sendsMade()");
    expect(
      "share: the room opens with the text in its composer and the files as chips, nothing sent, nothing kept",
      placed.path.startsWith("/room/") && placed.draft.includes("이 글 읽고") && placed.chips === 2 && placed.files === 1 && sendsAfter === sendsBefore && placed.kept === 0,
      { placed, sendsBefore, sendsAfter },
    );
    await go("/share?id=demo-share&demo=1&state=share");
    await sleep(500);
    await run(`document.querySelector(".share-cancel").click()`);
    await sleep(500);
    const cancelled = await run(`(async () => ({ path: location.pathname, kept: (await (await caches.open("picky-share-v1")).keys()).length }))()`);
    expect("share: cancel goes to the list and deletes what was kept", cancelled.path === "/" && cancelled.kept === 0, cancelled);
    await go("/share?id=demo-share&demo=1&state=shareUnpaired");
    await sleep(500);
    const unpairedShare = await run(`({ reason: !!document.querySelector(".share-reason"), rows: document.querySelectorAll(".share-room").length })`);
    expect("share: not paired yet, it says why and offers no room", unpairedShare.reason && unpairedShare.rows === 0, unpairedShare);

    // 11a. Pairing that waits for the Mac (screens/PairScreen.tsx, demo-transport `answerPairing`).
    const PAIR = `({
      waiting: !!document.querySelector(".pair-number"),
      number: document.querySelector(".pair-number .code-field")?.textContent ?? null,
      title: document.querySelector("h1")?.textContent ?? null,
      code: document.querySelector("#pair-code")?.value ?? null,
      focused: document.activeElement?.id ?? null,
      notice: document.querySelector(".notice.error")?.textContent ?? null,
      rooms: document.querySelectorAll(".room-row").length,
    })`;
    const submitPairCode = async () => {
      await run(`(() => {
        const el = document.querySelector("#pair-code");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "PCKY-2345");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await sleep(100);
      await run(`document.querySelector(".primary-button").click()`);
      await sleep(400);
    };
    await go("/?demo=1&state=unpaired");
    await sleep(400);
    await submitPairCode();
    const pairWaiting = await run(PAIR);
    expect("pairing: a right code waits for the Mac with its number", pairWaiting.waiting && pairWaiting.number === "47" && pairWaiting.title === "Mac에서 확인해 주세요", pairWaiting);
    await control(`answerPairing("rejected")`);
    await sleep(300);
    const pairRejected = await run(PAIR);
    expect(
      "pairing: declined on the Mac brings the form back empty, focused, with the reason",
      !pairRejected.waiting && pairRejected.code === "" && pairRejected.focused === "pair-code" && pairRejected.notice?.includes("거절"),
      pairRejected,
    );
    await submitPairCode();
    await run(`document.querySelector(".page .secondary-button").click()`);
    await sleep(300);
    const pairWithdrawn = await run(PAIR);
    const cancels = await control("pairingCancels()");
    expect("pairing: Cancel on the phone gives the request up and says so", !pairWithdrawn.waiting && cancels === 1 && pairWithdrawn.notice?.includes("취소"), { pairWithdrawn, cancels });
    await submitPairCode();
    await control(`answerPairing("timedOut")`);
    await sleep(300);
    const pairTimedOut = await run(PAIR);
    expect("pairing: no answer from the Mac ends the wait with the reason", !pairTimedOut.waiting && pairTimedOut.notice?.includes("5분"), pairTimedOut);
    await submitPairCode();
    await go("/?demo=1&state=unpaired");
    await sleep(400);
    const pairReloaded = await run(`({ ...${PAIR}, kept: JSON.stringify({ ...localStorage, ...sessionStorage }).includes("demo-ticket") })`);
    expect("pairing: a reload while waiting starts over and keeps no ticket", !pairReloaded.waiting && pairReloaded.code === "" && !pairReloaded.kept, pairReloaded);
    await submitPairCode();
    await control(`answerPairing("approved")`);
    await sleep(800);
    const pairApproved = await run(PAIR);
    expect("pairing: Connect on the Mac opens the rooms", !pairApproved.waiting && pairApproved.rooms > 0, pairApproved);

    // 11b. Quick capture (screens/InboxAddSheet.tsx): the room list's tray button opens the sheet; nothing leaves without a
    // title, a refusal keeps what was written, an added item closes the sheet with its reminder time, an add whose answer was
    // lost and is added again stays one item, a closed sheet keeps its
    // draft, a share fills it without adding, the Mac away blocks Add with the reason, and an older gateway shows no button.
    const CAPTURE = `({
      open: !!document.querySelector(".capture-sheet"),
      title: document.querySelector("#capture-title")?.value ?? null,
      notes: document.querySelector("#capture-notes")?.value ?? null,
      chips: document.querySelectorAll(".capture-sheet .attachment-chip").length,
      reason: document.querySelector(".capture-sheet .notice")?.textContent ?? null,
      addDisabled: document.querySelector(".capture-sheet .primary-button")?.disabled ?? null,
      listNotice: document.querySelector(".app-scroll > .notice.info")?.textContent ?? null,
      layer: history.state?.pickyLayer ?? 0,
    })`;
    const CAPTURE_BUTTON = `document.querySelector('.app-topbar [aria-label="수신함에 넣기"]')`;
    const SET_NOTES = (text) => `(() => {
      const el = document.querySelector("#capture-notes");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
    })()`;
    await reset();
    await go("/?demo=1");
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(700);
    const captureOpened = await run(CAPTURE);
    expect("capture: the list's button opens the sheet as one history entry", captureOpened.open && captureOpened.layer === 1, captureOpened);
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(200);
    const noTitle = await run(CAPTURE);
    expect("capture: Add without a title sends nothing and asks for one", noTitle.open && noTitle.reason?.includes("제목") && (await control("inboxAdds()")).length === 0, noTitle);
    await run(TYPE_FIELD("#capture-title", "치과 예약 전화"));
    await run(SET_NOTES("금요일 오후로"));
    await run(`[...document.querySelectorAll(".capture-when .group-choice")].find((chip) => chip.textContent === "1시간 뒤").click()`);
    await sleep(100);
    await control(`refuseNextInboxAdd("inboxRateLimited")`);
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(500);
    const captureRefused = await run(CAPTURE);
    expect("capture: a refusal keeps the sheet and what was written, and says why", captureRefused.open && captureRefused.title === "치과 예약 전화" && captureRefused.notes === "금요일 오후로" && captureRefused.reason?.includes("너무 많아요"), captureRefused);
    const captureTapped = Date.now();
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(600);
    const captureAdded = await run(CAPTURE);
    const captureAdds = await control("inboxAdds()");
    const captureDeliverAt = Date.parse(captureAdds[0]?.deliverAt ?? "");
    expect(
      "capture: added with the title, the notes and an absolute time an hour ahead; the sheet closes and the list says when",
      !captureAdded.open && captureAdds.length === 1 && captureAdds[0].title === "치과 예약 전화" && captureAdds[0].body === "금요일 오후로" && captureAdds[0].deliverAt?.endsWith("Z")
        && captureDeliverAt >= captureTapped + 59 * 60_000 && captureDeliverAt <= captureTapped + 62 * 60_000 && captureAdded.listNotice?.includes("알려 드릴게요") && (await run(`localStorage.getItem("picky.captureDraft")`)) === null,
      { captureAdded, captureAdds },
    );
    // An add whose answer was lost after the Mac kept it: the sheet says it is not known, and Add again with nothing changed
    // sends the same key, so the Mac's inbox still holds one item and the sheet closes as added.
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(500);
    await run(TYPE_FIELD("#capture-title", "보험 서류 보내기"));
    await run(`[...document.querySelectorAll(".capture-when .group-choice")].find((chip) => chip.textContent === "1시간 뒤").click()`);
    await sleep(100);
    const keysBeforeLost = (await control("inboxAddKeys()")).length;
    await control("loseNextInboxAddAnswer()");
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(500);
    const captureLost = await run(CAPTURE);
    await sleep(1_100);
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(600);
    const captureRetried = await run(CAPTURE);
    const lostKeys = (await control("inboxAddKeys()")).slice(keysBeforeLost);
    const keptAfterRetry = (await control("inboxAdds()")).filter((add) => add.title === "보험 서류 보내기");
    expect(
      "capture: an add whose answer was lost, added again unchanged, is one item in the Mac's inbox and the sheet closes as added",
      captureLost.open && captureLost.reason?.includes("Mac 수신함을 먼저 확인") && lostKeys.length === 2 && typeof lostKeys[0] === "string" && lostKeys[0] === lostKeys[1]
        && keptAfterRetry.length === 1 && !captureRetried.open && captureRetried.listNotice?.includes("알려 드릴게요")
        && (await run(`localStorage.getItem("picky.captureRequest")`)) === null,
      { captureLost, captureRetried, lostKeys, keptAfterRetry: keptAfterRetry.length },
    );
    // An add still on its way when the sheet goes (the layout turns over, as when a Fold unfolds): once it is added the draft
    // is gone and the list says so, so the same item is not offered again.
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(500);
    await run(TYPE_FIELD("#capture-title", "택배"));
    // A full store leaves the previous text on disk. A successful send still clears it.
    await run(`globalThis.restoreCaptureStorage = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === "picky.captureDraft" || key === "picky.captureRequest") throw new DOMException("Full", "QuotaExceededError");
        return globalThis.restoreCaptureStorage.call(this, key, value);
      }; true`);
    await run(TYPE_FIELD("#capture-title", "택배 받기"));
    const staleTitle = await run(`JSON.parse(localStorage.getItem("picky.captureDraft")).title`);
    expect("capture: a full store kept the earlier text while the sheet has the edit", staleTitle === "택배" && (await run(CAPTURE)).title === "택배 받기", staleTitle);
    await control("holdInboxAdds()");
    await run(`document.querySelector(".capture-sheet .primary-button").click()`);
    await sleep(200);
    await tab.send("Emulation.setDeviceMetricsOverride", DESKTOP);
    await sleep(500);
    await run(`Storage.prototype.setItem = globalThis.restoreCaptureStorage; delete globalThis.restoreCaptureStorage`);
    const goneWhileSending = await run(CAPTURE);
    await control("settleInboxAdds()");
    await sleep(500);
    const afterGone = await run(`({ draft: localStorage.getItem("picky.captureDraft"), notice: document.querySelector(".notice.info")?.textContent ?? null })`);
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(500);
    const reopenedAfterGone = await run(CAPTURE);
    expect(
      "capture: added after its sheet went away, the draft is cleared and the list says it was added",
      !goneWhileSending.open && afterGone.draft === null && afterGone.notice?.includes("수신함에 넣었어요") && reopenedAfterGone.title === "",
      { goneWhileSending, afterGone, reopenedAfterGone },
    );
    await go("/?demo=1");
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(500);
    await run(TYPE_FIELD("#capture-title", "우유 사기"));
    await run(`history.back()`);
    await sleep(500);
    const closedByBack = await run(CAPTURE);
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(500);
    const reopenedDraft = await run(CAPTURE);
    expect("capture: back closes the sheet, and the draft is there when it opens again", !closedByBack.open && reopenedDraft.open && reopenedDraft.title === "우유 사기", { closedByBack, reopenedDraft });
    await run(`document.querySelector(".capture-sheet .sheet-cancel").click()`);
    await sleep(300);
    await go("/share?id=demo-share&demo=1&state=share");
    await sleep(600);
    const addsBeforeShare = (await control("inboxAdds()")).length;
    await run(`document.querySelector(".share-inbox").click()`);
    await sleep(1_200);
    const sharedCapture = await run(`(async () => ({ ...${CAPTURE}, path: location.pathname, kept: (await (await caches.open("picky-share-v1")).keys()).length }))()`);
    expect(
      "capture from a share: the sheet opens over the list filled with the share, keeping the draft's title, and adds nothing by itself",
      sharedCapture.open && sharedCapture.path === "/" && sharedCapture.title === "우유 사기" && sharedCapture.notes?.includes("PWA 공유 대상 정리") && sharedCapture.notes?.includes("https://developer.mozilla.org")
        && sharedCapture.chips === 2 && sharedCapture.kept === 0 && (await control("inboxAdds()")).length === addsBeforeShare,
      sharedCapture,
    );
    await run(`document.querySelector(".capture-sheet .sheet-cancel").click()`);
    await sleep(300);
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(1_000);
    const sharedKept = await run(CAPTURE);
    expect(
      "capture from a share: closed without a change and opened again, the shared text and files are still there",
      sharedKept.open && sharedKept.notes?.includes("https://developer.mozilla.org") && sharedKept.chips === 2,
      sharedKept,
    );
    await go("/?demo=1&state=offline");
    await run(`${CAPTURE_BUTTON}.click()`);
    await sleep(600);
    const captureAway = await run(CAPTURE);
    expect("capture: with the Mac away, Add is off and the sheet says why, keeping the draft", captureAway.open && captureAway.addDisabled === true && captureAway.reason?.includes("Mac에 연결") && captureAway.title === "우유 사기", captureAway);
    await go("/?demo=1&state=oldGateway");
    const oldButton = await run(`!!${CAPTURE_BUTTON}`);
    expect("capture: a gateway without inbox.add shows no button", oldButton === false, oldButton);
    await go("/?new=inbox&demo=1");
    await sleep(400);
    const captureShortcut = await run(`({ ...${CAPTURE}, search: location.search })`);
    expect("capture: the Home Screen shortcut opens the sheet over the list", captureShortcut.open && !captureShortcut.search.includes("new="), captureShortcut);

    // 11c. Locking remote access (docs/remote-pwa-plan.md decision 26): settings asks once, the phone itself goes to the
    // lock screen with nothing else drawn, a launch while locked shows no saved conversation, and once the Mac turns it
    // back on the app carries on with the draft it had.
    const LOCK = `({
      screen: document.querySelector(".remote-locked h1")?.textContent ?? null,
      rows: document.querySelectorAll(".room-row").length,
      room: !!document.querySelector(".room-scroll"),
      dialog: document.querySelector("[role=alertdialog] .dialog-title")?.textContent ?? null,
      remembered: localStorage.getItem("picky.remoteLocked"),
    })`;
    await reset();
    await go("/room/s-release?demo=1");
    await run(`(() => {
      const el = document.querySelector(".composer-editor");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "잠그기 전에 쓰던 글");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(300);
    await go("/settings?demo=1");
    await sleep(400);
    const lockRow = await run(`(() => { const row = [...document.querySelectorAll(".settings-row")].find((candidate) => candidate.textContent.includes("원격 접속 잠그기")); row?.click(); return row ? "found" : "missing"; })()`);
    await sleep(200);
    const lockAsked = await run(LOCK);
    expect("lock: settings' row asks once before locking", lockRow !== "missing" && lockAsked.dialog === "원격 접속을 잠글까요?" && (await control("remoteLocks()")) === 0, lockAsked);
    await run(`document.querySelector("[role=alertdialog] .secondary-button.destructive").click()`);
    await sleep(500);
    const lockShown = await run(LOCK);
    expect(
      "lock: this phone goes to the lock screen too, nothing else drawn, and remembers it",
      lockShown.screen === "원격 접속이 잠겨 있어요" && lockShown.rows === 0 && !lockShown.room && lockShown.remembered === "1" && (await control("remoteLocks()")) === 1,
      lockShown,
    );
    await control("unlockRemote()");
    await sleep(600);
    await go("/room/s-release?demo=1");
    const unlocked = await run(`({ ...${LOCK}, draft: document.querySelector(".composer-editor")?.value ?? null })`);
    expect("lock: turned back on, the app carries on with its draft", unlocked.screen === null && unlocked.room && unlocked.draft === "잠그기 전에 쓰던 글", unlocked);
    await go("/room/s-archive?demo=1&state=remoteLocked");
    await run(`(() => {
      const demo = globalThis.__pickyDemo;
      const saved = demo.control.sessionCopy("s-archive");
      demo.store.showSavedCopy({ loadSession: async () => ({ savedAt: Date.now() - 60000, session: saved }) });
    })()`);
    await sleep(400);
    const lockedLaunch = await run(`({ ...${LOCK}, text: document.body.textContent.includes("보관 플로우") })`);
    expect("lock: a launch while locked shows the lock screen and no saved conversation", lockedLaunch.screen === "원격 접속이 잠겨 있어요" && !lockedLaunch.room && !lockedLaunch.text, lockedLaunch);

    // 11d. A share whose origin was not confirmed (plan decision 20): everything shown, Continue or Discard first, and its text
    // never joins a draft without asking. Nothing is ever sent.
    const SHARE_STATE = `(async () => ({
      path: location.pathname,
      asked: !!document.querySelector(".share-unverified"),
      text: document.querySelector(".share-text")?.textContent ?? "",
      files: [...document.querySelectorAll(".share-file")].map((row) => row.textContent),
      rooms: document.querySelectorAll(".share-room").length,
      overDraft: !!document.querySelector(".share-over-draft"),
      kept: (await (await caches.open("picky-share-v1")).keys()).length,
    }))()`;
    await reset();
    await go("/share?id=demo-share&demo=1&state=shareUnverified");
    await sleep(600);
    const unverified = await run(SHARE_STATE);
    expect(
      "unverified share: shows every text and file with its size and asks before offering any room",
      unverified.asked && unverified.rooms === 0 && unverified.text.includes("이 글 읽고") && unverified.text.includes("https://developer.mozilla.org")
        && unverified.files.length === 2 && unverified.files.every((row) => /\d/.test(row)) && unverified.kept > 0,
      unverified,
    );
    await run(`document.querySelector(".share-discard").click()`);
    await sleep(500);
    const discarded = await run(SHARE_STATE);
    expect("unverified share: Discard deletes what was kept and goes to the list", discarded.path === "/" && discarded.kept === 0, discarded);

    await go("/share?id=demo-share&demo=1&state=shareUnverified");
    await sleep(600);
    await run(`localStorage.setItem("picky.draft.main", "쓰던 글")`);
    const sendsBeforeUnverified = await control("sendsMade()");
    await run(`document.querySelector(".share-continue").click()`);
    await sleep(300);
    const continued = await run(SHARE_STATE);
    expect("unverified share: Continue offers the rooms", !continued.asked && continued.rooms > 0, continued);
    await run(`document.querySelector('.share-room[data-room-id="main"]').click()`);
    await sleep(300);
    const overDraft = await run(SHARE_STATE);
    expect("unverified share: a room with a draft asks before adding to it", overDraft.overDraft && overDraft.path === "/share" && overDraft.kept > 0, overDraft);
    const questionFocus = await run(`document.activeElement?.classList.contains("share-draft-cancel") ?? false`);
    expect("unverified share: focus moves into the question", questionFocus === true, questionFocus);
    await run(`document.querySelector(".share-draft-cancel").click()`);
    await sleep(300);
    const rowFocus = await run(`document.activeElement?.dataset.roomId ?? null`);
    expect("unverified share: Cancel gives focus back to the room that was picked", rowFocus === "main", rowFocus);
    const draftAfterCancel = await run(`localStorage.getItem("picky.draft.main")`);
    const cancelState = await run(SHARE_STATE);
    expect("unverified share: Cancel leaves the room's draft alone and the rooms on screen", draftAfterCancel === "쓰던 글" && !cancelState.overDraft && cancelState.rooms > 0, { draftAfterCancel, cancelState });
    await run(`document.querySelector('.share-room[data-room-id="main"]').click()`);
    await sleep(300);
    await run(`document.querySelector(".share-draft-append").click()`);
    await sleep(900);
    const appended = await run(`({ path: location.pathname, draft: document.querySelector(".composer-editor")?.value ?? "" })`);
    expect(
      "unverified share: Add after the draft puts it after the draft and sends nothing",
      appended.path === "/room/main" && appended.draft.startsWith("쓰던 글") && appended.draft.includes("이 글 읽고") && (await control("sendsMade()")) === sendsBeforeUnverified,
      appended,
    );
    // A long share: every name whole, direction controls shown as marks, Discard and Continue still on screen; the text goes
    // into the composer without the controls.
    await run(`localStorage.removeItem("picky.draft.main")`);
    await go("/share?id=demo-share&demo=1&state=shareUnverifiedLong");
    await sleep(600);
    const long = await run(`(() => {
      const names = [...document.querySelectorAll(".share-file .attachment-name")];
      const button = document.querySelector(".share-continue").getBoundingClientRect();
      return {
        cut: names.filter((name) => name.scrollWidth > name.clientWidth + 1).length,
        longName: names.some((name) => name.textContent.includes("정말-마지막.pdf") && name.textContent.includes("⟨U+202E⟩")),
        marked: document.querySelector(".share-text").textContent.includes("⟨U+202E⟩"),
        buttonVisible: button.bottom <= innerHeight && button.top >= 0,
      };
    })()`);
    expect("unverified share: long names whole, controls marked, Continue still on screen", long.cut === 0 && long.longName && long.marked && long.buttonVisible, long);
    await run(`document.querySelector(".share-continue").click()`);
    await sleep(300);
    const pickerPreview = await run(`document.querySelector(".share-preview")?.textContent ?? null`);
    expect(
      "unverified share: the room picker's preview has no direction controls and no marks",
      pickerPreview !== null && pickerPreview.includes("knil-ruoy") && !/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(pickerPreview) && !pickerPreview.includes("⟨U+"),
      pickerPreview?.slice(0, 80),
    );
    await run(`document.querySelector(".share-room[data-room-id=main]").click()`);
    await sleep(900);
    const longPlaced = await run(`document.querySelector(".composer-editor")?.value ?? ""`);
    expect("unverified share: the composer gets the text without direction controls", longPlaced.includes("knil-ruoy") && !/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(longPlaced), longPlaced.slice(0, 80));
    await run(`localStorage.removeItem("picky.draft.main")`);

    // A share whose origin was confirmed goes on as before: no question, a draft is added to as it always was.
    await go("/share?id=demo-share&demo=1&state=share");
    await sleep(600);
    await run(`localStorage.setItem("picky.draft.main", "쓰던 글")`);
    const verified = await run(SHARE_STATE);
    expect("verified share: no question, the rooms are offered at once", !verified.asked && verified.rooms > 0, verified);
    await run(`document.querySelector('.share-room[data-room-id="main"]').click()`);
    await sleep(900);
    const verifiedPlaced = await run(`({ path: location.pathname, draft: document.querySelector(".composer-editor")?.value ?? "" })`);
    expect("verified share: picked over a draft without a question, as before", verifiedPlaced.path === "/room/main" && verifiedPlaced.draft.startsWith("쓰던 글"), verifiedPlaced);
    await run(`localStorage.removeItem("picky.draft.main")`);

    // 11e. A shrunk photo's "Original" (plan decision 17): only on a photo the phone shrank, the original's bytes go up, and
    // an original over 20 MB stays smaller with the reason under the chips.
    const ATTACH_PHOTO = (width, height, padBytes = 0) => `(async () => {
      const canvas = new OffscreenCanvas(${width}, ${height});
      const context = canvas.getContext("2d");
      for (let i = 0; i < 400; i += 1) {
        context.fillStyle = "hsl(" + ((i * 47) % 360) + " 70% 50%)";
        context.fillRect((i * 97) % ${width}, (i * 61) % ${height}, 180, 120);
      }
      const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
      const file = new File([jpeg, new Uint8Array(${padBytes})], "photo.jpeg", { type: "image/jpeg" });
      const input = document.querySelector(".composer input[type=file]:not([capture])");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return file.size;
    })()`;
    const CHIP = `(() => {
      const chip = document.querySelector(".composer-attachments .attachment-chip:last-child");
      const toggle = chip?.querySelector(".attachment-original");
      return { toggle: !!toggle, pressed: toggle?.getAttribute("aria-pressed") ?? null, size: chip?.querySelector(".attachment-size")?.textContent ?? null, note: document.querySelector(".attachment-note")?.textContent ?? null };
    })()`;
    await go("/room/s-release?demo=1");
    await sleep(400);
    const bigSize = await run(ATTACH_PHOTO(4000, 3000));
    await sleep(2500);
    const shrunk = { chip: await run(CHIP), uploads: await control("uploads()") };
    const shrunkUpload = shrunk.uploads.at(-1);
    expect("original: a large photo goes smaller and its chip offers Original", shrunk.chip.toggle && shrunk.chip.pressed === "false" && shrunkUpload?.size < bigSize && shrunkUpload?.name === "photo.jpg", { shrunk, bigSize });
    await run(`document.querySelector(".composer-attachments .attachment-chip:last-child .attachment-original").click()`);
    await sleep(800);
    const original = { chip: await run(CHIP), uploads: await control("uploads()") };
    expect(
      "original: Original sends that photo's own bytes and the chip's size changes",
      original.chip.pressed === "true" && original.uploads.at(-1)?.size === bigSize && original.uploads.at(-1)?.name === "photo.jpeg" && original.chip.size !== shrunk.chip.size,
      { original, bigSize },
    );
    await run(`document.querySelector(".composer-attachments .attachment-chip:last-child .attachment-remove:last-child").click()`);
    await sleep(200);
    await run(ATTACH_PHOTO(800, 600));
    await sleep(1500);
    const small = await run(CHIP);
    expect("original: a photo small enough to go as it is has no Original", !small.toggle && small.size !== null, small);
    await run(`document.querySelector(".composer-attachments .attachment-chip:last-child .attachment-remove:last-child").click()`);
    await sleep(200);
    await run(ATTACH_PHOTO(4000, 3000, 21 * 1024 * 1024));
    await sleep(3000);
    const uploadsBeforeHuge = (await control("uploads()")).length;
    await run(`document.querySelector(".composer-attachments .attachment-chip:last-child .attachment-original").click()`);
    await sleep(500);
    const huge = { chip: await run(CHIP), uploads: (await control("uploads()")).length };
    expect(
      "original: an original over 20 MB stays smaller, nothing goes up again, and the reason shows",
      huge.chip.pressed === "false" && huge.uploads === uploadsBeforeHuge && huge.chip.note?.includes("20MB"),
      huge,
    );

    // The shrinking code is a chunk loaded on first attach; when it cannot arrive, the photo goes as it is instead of failing.
    await tab.send("Network.enable");
    await tab.send("Network.setBlockedURLs", { urls: ["*photo-upload-*"] });
    await go("/room/s-release?demo=1");
    await sleep(400);
    const unshrunkSize = await run(ATTACH_PHOTO(4000, 3000));
    await sleep(1500);
    const unshrunk = { chip: await run(CHIP), last: (await control("uploads()")).at(-1) };
    await tab.send("Network.setBlockedURLs", { urls: [] });
    await tab.send("Network.disable");
    expect(
      "original: without the shrinking code the photo goes as it is, not as a failure",
      unshrunk.last?.size === unshrunkSize && unshrunk.last?.name === "photo.jpeg" && !unshrunk.chip.toggle,
      unshrunk,
    );

    // 11f. Inbox and alarm pushes per device (screens/SettingsScreen.tsx): two switches, hidden for an older gateway.
    const KINDS = `({ inbox: document.querySelector(".push-kind-inbox")?.dataset.on ?? null, alarms: document.querySelector(".push-kind-alarms")?.dataset.on ?? null })`;
    await go("/settings?demo=1&state=pushPrompt");
    await run(`globalThis.__pickyDemo.store.pushSubscribed.value = true`);
    await sleep(500);
    const kindsOn = await run(KINDS);
    expect("push kinds: inbox and alarm switches, on by default", kindsOn.inbox === "true" && kindsOn.alarms === "true", kindsOn);
    await run(`document.querySelector(".push-kind-alarms").click()`);
    await sleep(300);
    const kindsOff = await run(KINDS);
    expect("push kinds: turning alarms off keeps inbox on", kindsOff.inbox === "true" && kindsOff.alarms === "false", kindsOff);
    await go("/settings?demo=1&state=oldGateway");
    await run(`globalThis.__pickyDemo.store.pushSubscribed.value = true`);
    await sleep(500);
    const kindsOld = await run(KINDS);
    expect("push kinds: an older gateway shows no switches", kindsOld.inbox === null && kindsOld.alarms === null, kindsOld);

    // 11f'. Chrome on Android may hide a notification as possible spam: only there, settings say how to show it.
    const SPAM_NOTE = `document.querySelector(".push-android-spam")?.textContent ?? null`;
    await go("/settings?demo=1&state=pushPrompt");
    await run(`globalThis.__pickyDemo.store.pushSubscribed.value = true`);
    await sleep(500);
    const spamElsewhere = await run(SPAM_NOTE);
    await go("/settings?demo=1&state=android");
    await sleep(300);
    const spamBeforeOn = await run(SPAM_NOTE);
    await run(`globalThis.__pickyDemo.store.pushSubscribed.value = true`);
    await sleep(500);
    const spamAndroid = await run(SPAM_NOTE);
    expect(
      "Android spam note: shown on Android with notifications on, not before they are on, not on other platforms",
      spamElsewhere === null && spamBeforeOn === null && spamAndroid?.includes("스팸일 수 있음") && spamAndroid.includes("항상 허용"),
      { spamElsewhere, spamBeforeOn, spamAndroid },
    );

    // 11g. A phone the gateway revoked because nobody used it (plan decision 28): the pairing screen says why.
    await go("/?demo=1&state=inactiveRevoked");
    await sleep(600);
    const revokedNotice = await run(`document.querySelector(".pair-revoked")?.textContent ?? null`);
    expect("revoked for inactivity: the pairing screen says why", revokedNotice?.includes("오래 쓰지 않아") === true, revokedNotice);
    await go("/?demo=1&state=unpaired");
    await sleep(600);
    const plainPair = await run(`!!document.querySelector(".pair-revoked")`);
    expect("revoked for inactivity: an ordinary pairing screen says nothing of it", plainPair === false, plainPair);

    // 12. Share to another app: drawn only where the browser has a share sheet.
    const SHARE_BUTTONS = `(async () => {
      document.querySelector(".bubble--agent").click();
      await new Promise((done) => setTimeout(done, 200));
      return {
        actions: document.querySelectorAll(".bubble-actions.is-open .bubble-action").length,
        share: [...document.querySelectorAll(".bubble-actions.is-open .bubble-action")].some((button) => button.textContent === "공유"),
      };
    })()`;
    const noShare = await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Navigator.prototype.share; delete Navigator.prototype.canShare;" });
    await go("/room/s-release?demo=1");
    await sleep(300);
    const hidden = await run(SHARE_BUTTONS);
    expect("share out: no Share button where the browser cannot share", hidden.actions > 0 && !hidden.share, hidden);
    await tab.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: noShare.identifier });
    const withShare = await tab.send("Page.addScriptToEvaluateOnNewDocument", {
      source: "Navigator.prototype.share = function (data) { window.__shared = data; return Promise.resolve(); }; Navigator.prototype.canShare = function () { return true; };",
    });
    await go("/room/s-release?demo=1");
    await sleep(300);
    const shown = await run(SHARE_BUTTONS);
    await run(`[...document.querySelectorAll(".bubble-actions.is-open .bubble-action")].find((button) => button.textContent === "공유").click()`);
    await sleep(100);
    const sharedText = await run(`window.__shared?.text ?? null`);
    expect("share out: the reply's Share button hands its text to the share sheet", shown.share && typeof sharedText === "string" && sharedText.length > 0, { shown, sharedText });
    const android = await tab.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `Object.defineProperty(navigator, "userAgent", { value: "Android Chrome/158" });
        navigator.share = async data => {
          window.__shared = data;
          if (data.files) throw new DOMException("Permission denied", "NotAllowedError");
        };`,
    });
    await go("/preview?room=s-release&path=notes.md&demo=1");
    await run(`document.querySelector(".preview-share").click()`);
    const markdown = await run(`window.__shared?.text ?? ""`);
    expect("Android: the first tap shares Markdown source despite canShare(files)", markdown.startsWith("# notes.md\n") && markdown.endsWith("- 둘째 줄\n"), markdown);
    await go("/preview?room=s-release&path=photo.png&demo=1");
    await run(`document.querySelector(".preview-share").click()`);
    await sleep(200);
    const retry = await run(`document.querySelector('.image-viewer [role=status]')?.textContent.includes('한 번 더') && window.__shared?.files?.[0]?.name === 'photo.png'`);
    await run(`document.querySelector(".preview-share").click()`);
    await sleep(100);
    const failed = await run(`document.querySelector('.image-viewer [role=status]')?.textContent === '공유하지 못했어요'`);
    expect("file permission denied twice: one retry then failure", retry && failed, { retry, failed });
    await tab.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: android.identifier });
    await tab.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: withShare.identifier });

    // 13. Code loaded on first use that does not arrive (ui/lazy.tsx): a page still on an older build after Picky
    // updated asks for chunks the gateway no longer has. The sheet closes and says so; the screen offers "Try again".
    await tab.send("Network.enable");
    await tab.send("Network.setBlockedURLs", { urls: ["*room-sheets-*"] });
    await go("/room/s-release?demo=1");
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(600);
    const sheetFailed = await run(`({ menu: !!document.querySelector(".room-menu"), note: document.querySelector(".composer-note.is-error")?.textContent ?? null, layer: history.state?.pickyLayer ?? 0 })`);
    expect("lazy sheet: blocked code closes the menu, says so above the composer, and leaves no entry", !sheetFailed.menu && sheetFailed.note?.includes("열지 못했어요") && sheetFailed.layer === 0, sheetFailed);
    await tab.send("Network.setBlockedURLs", { urls: [] });
    await run(`document.querySelector(".hdr-menu").click()`);
    await sleep(600);
    const sheetAgain = await run(`({ menu: !!document.querySelector(".room-menu"), note: document.querySelector(".composer-note.is-error")?.textContent ?? null })`);
    expect("lazy sheet: the next tap asks again, opens it, and the failure line goes", sheetAgain.menu && sheetAgain.note === null, sheetAgain);
    // The list's line for the New Pickle sheet: gone after a few seconds, and at once when the next tap opens the sheet.
    const LIST_NOTE = `document.querySelector(".app-scroll > .notice.error")?.textContent ?? null`;
    await tab.send("Network.setBlockedURLs", { urls: ["*secondary-screens-*"] });
    await go("/?demo=1");
    await run(`document.querySelector(".app-topbar .list-new").click()`);
    await sleep(500);
    const listFailed = await run(`({ sheet: !!document.querySelector("[role=dialog]"), note: ${LIST_NOTE} })`);
    expect("lazy sheet on the list: the New Pickle sheet closes and the list says so", !listFailed.sheet && listFailed.note?.includes("열지 못했어요"), listFailed);
    await sleep(4_300);
    const listLater = await run(LIST_NOTE);
    expect("lazy sheet on the list: the line goes after a few seconds", listLater === null, listLater);
    await run(`document.querySelector(".app-topbar .list-new").click()`);
    await sleep(500);
    const listFailedAgain = await run(LIST_NOTE);
    await tab.send("Network.setBlockedURLs", { urls: [] });
    await run(`document.querySelector(".app-topbar .list-new").click()`);
    await sleep(600);
    const listOpened = await run(`({ sheet: !!document.querySelector("[role=dialog]"), note: ${LIST_NOTE} })`);
    expect(
      "lazy sheet on the list: the next tap that opens the sheet takes the line away at once",
      listFailedAgain !== null && listOpened.sheet && listOpened.note === null,
      { listFailedAgain, listOpened },
    );
    await tab.send("Network.setBlockedURLs", { urls: ["*secondary-screens-*"] });
    await go("/settings?demo=1");
    await sleep(400);
    const screenFailed = await run(`({ retry: !!document.querySelector(".lazy-retry"), spinner: !!document.querySelector("[aria-busy=true] .loading-row") })`);
    expect("lazy screen: blocked code shows Try again, not an endless spinner", screenFailed.retry && !screenFailed.spinner, screenFailed);
    await tab.send("Network.setBlockedURLs", { urls: [] });
    await run(`document.querySelector(".lazy-retry").click()`);
    await sleep(600);
    const screenAgain = await run(`({ retry: !!document.querySelector(".lazy-retry"), title: document.querySelector(".app-topbar-title")?.textContent ?? null })`);
    expect("lazy screen: Try again loads it", !screenAgain.retry && screenAgain.title !== null, screenAgain);
    // The markdown renderer is a chunk too (room/markdown/Markdown.tsx): without it a reply reads as its plain text, the
    // table's cells included, and with it the same room draws the table.
    const MARKDOWN = `({
      plain: [...document.querySelectorAll(".room-scroll .md-plain")].map((p) => p.textContent).join("\\n"),
      tables: document.querySelectorAll(".room-scroll .md table").length,
    })`;
    await tab.send("Network.setBlockedURLs", { urls: ["*markdown-render-*"] });
    await go("/room/s-archive?demo=1");
    const markdownBlocked = await run(MARKDOWN);
    expect("markdown blocked: the reply reads as plain text with its table's cells", markdownBlocked.tables === 0 && markdownBlocked.plain.includes("| HUD 카드 |"), markdownBlocked);
    await tab.send("Network.setBlockedURLs", { urls: [] });
    await go("/room/s-archive?demo=1");
    const markdownLoaded = await run(MARKDOWN);
    expect("markdown loaded: the same reply draws its table", markdownLoaded.tables > 0 && !markdownLoaded.plain.includes("| HUD 카드 |"), markdownLoaded);
    await tab.send("Network.disable");

    // 14. Paths cut from their start (New Pickle sheet, tool history, the diff's file list): the characters stay in the
    // path's own order, a leading `/` first, and an overflow hides the start, never the end.
    const PATHS = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((box) => {
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const text = node?.textContent ?? "";
      const glyph = (index) => { const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1); return range.getBoundingClientRect(); };
      const boxRect = box.getBoundingClientRect();
      const first = text ? glyph(0) : undefined;
      const last = text ? glyph(text.length - 1) : undefined;
      return {
        text,
        inOrder: !!first && !!last && first.left < last.left,
        endShown: !!last && last.right <= boxRect.right + 1,
        startShown: !!first && first.left >= boxRect.left - 1,
        overflows: box.scrollWidth > box.clientWidth + 1,
      };
    })`;
    const pathsRead = (paths) => paths.length > 0 && paths.every((path) => path.inOrder && path.endShown && path.startShown !== path.overflows);
    await reset();
    await go("/?demo=1&new=pickle");
    await sleep(600);
    const sheetPaths = await run(PATHS(".folder-path"));
    const koreanPath = sheetPaths.find((path) => path.text === "/Users/you/문서/회의 메모");
    const longPath = sheetPaths.find((path) => path.text.endsWith("/remote-phone-test-findings/agentd"));
    const shortPath = sheetPaths.find((path) => path.text === "/Users/you/Pickles/picky");
    expect(
      "New Pickle sheet: folder paths read in order, a short or Korean one whole, a long one cut at its start",
      pathsRead(sheetPaths) && koreanPath?.startShown && shortPath?.startShown && longPath?.overflows && !longPath.startShown,
      sheetPaths,
    );
    await go("/room/s-release?demo=1");
    await run(`document.querySelector(".activity-head").click()`);
    await sleep(700);
    const toolPaths = await run(PATHS(".tool-row-context"));
    expect("tool history: each call's folder reads in order with its end shown", pathsRead(toolPaths), toolPaths);
    await go("/room/s-release?demo=1", WIDE_1440);
    await run(`document.querySelector(".hdr-work").click()`);
    await sleep(500);
    await run(`document.querySelector("#work-tab-changes").click()`);
    await sleep(400);
    await run(`document.querySelector(".panel-list > .panel-tabs .panel-tab:nth-child(2)").click()`);
    await sleep(500);
    const diffPaths = await run(PATHS(".diff-index-path"));
    expect("diff file list: each path reads in order with its end shown", pathsRead(diffPaths), diffPaths);

    // 15. The recording timer counts in a room that is not working (room/composer/Composer.tsx `VoiceRow`): the room's own
    // clock stops while it is idle, which is when people dictate. The microphone is a Web Audio stream of a steady tone.
    // The row is a live region, so what a screen reader reads of it holds no ticking time.
    await go("/room/s-release?demo=1");
    await run(`navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    }`);
    await run(`document.querySelector('button[aria-label="음성 입력"]').click()`);
    await sleep(2400);
    const timer = await run(`document.querySelector(".voice-row.is-listening .voice-primary")?.textContent ?? null`);
    expect("dictation in an idle room: the timer counts the seconds", /0:0[23]$/.test(timer ?? ""), { timer });
    const spoken = await run(`(() => {
      const row = document.querySelector(".voice-row[role=status]").cloneNode(true);
      row.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
      return row.textContent;
    })()`);
    expect("dictation: the live region reads the state without the ticking time", spoken?.includes("듣는 중") && !/\d:\d\d/.test(spoken), { spoken });
    await run(`document.querySelector(".voice-cancel")?.click()`);

    {
      // Questions. The room is given its session directly: what is checked is how the phone draws and answers it.
      const setSession = (roomId, patch) => run(`(() => {
        const room = globalThis.__pickyDemo.store.runtime("${roomId}");
        const { session } = room.value;
        room.value = { ...room.value, session: { ...session, ...(${patch})(session) } };
      })()`);
      const ask = async (request) => {
        await go("/room/s-models?demo=1");
        await setSession("s-models", `(session) => ({ pendingExtensionUiRequest: { ...session.pendingExtensionUiRequest, options: undefined, ...${JSON.stringify(request)} } })`);
        await sleep(300);
      };

      // What it asks takes inline markdown only.
      const asked = "- first\n- second **bold**\n1. x\n---\n    indented";
      await ask({ title: "- pick `one`", description: asked });
      const words = await run(`(() => {
        const read = (selector) => { const node = document.querySelector(selector); return { text: node.innerText, blocks: node.querySelectorAll("ul, ol, hr, pre, h1, h2, h3, table, blockquote").length, bold: node.querySelector("strong")?.textContent ?? null }; };
        return { title: read(".q-bubble .q-title"), description: read(".q-bubble .q-description") };
      })()`);
      expect("question text: no blocks, its lines and indents kept", words.title.text === "- pick one" && words.title.blocks === 0
        && words.description.text === "- first\n- second bold\n1. x\n---\n    indented" && words.description.blocks === 0 && words.description.bold === "bold", words);

      // A step left empty keeps its way back.
      const steps = { method: "askUserQuestion", title: "Plan", questions: [{ id: "note", type: "text", label: "Note", required: false, prompt: "A note?" }, { id: "go", type: "text", label: "Go", prompt: "Go?" }] };
      await ask(steps);
      await run(`document.querySelector(".q-foot .q-btn.is-primary").click()`);
      await sleep(200);
      const chips = await run(`[...document.querySelectorAll(".q-prev .q-chip")].map((chip) => chip.innerText.replace(/\\s+/g, " ").trim())`);
      const onward = await run(`document.querySelector(".q-step").textContent`);
      expect("question steps: an empty answer has a chip too", onward === "2 / 2" && JSON.stringify(chips) === JSON.stringify(["Note —"]), { onward, chips });
      await run(`document.querySelector(".q-prev .q-chip")?.click()`);
      await sleep(200);
      const stepBack = await run(`document.querySelector(".q-step").textContent`);
      expect("question steps: the chip goes back to that step", stepBack === "1 / 2", stepBack);

      // A refused answer: one retry at a time, and once it is taken nothing can be answered again until the question closes.
      await ask({ options: ["alpha-long-option-name", "beta-long-option-name", "gamma-long-option-name"] });
      await control("holdAnswers()");
      await run(`document.querySelector(".q-opt").click()`);
      await sleep(100);
      await control(`settleAnswers("refused")`);
      await sleep(200);
      await control("holdAnswers()");
      await run(`document.querySelector(".q-failed .q-link").click()`);
      await sleep(100);
      await run(`document.querySelector(".q-failed .q-link")?.click()`);
      await sleep(100);
      const retried = await control("heldAnswers()");
      expect("question retry: a second press while it is on its way sends nothing", retried === 1, retried);
      await control(`settleAnswers("taken")`);
      await sleep(200);
      const locked = await run(`({ open: [...document.querySelectorAll(".q-bubble button")].filter((button) => !button.disabled).length, sending: document.querySelector(".q-bubble").classList.contains("is-sending") })`);
      expect("question taken: locked until the Mac closes it", locked.open === 0 && locked.sending, locked);

      // What was typed is kept also when the room is left before the next paint.
      await go("/room/s-keys?demo=1");
      await run(`(async () => {
        const field = document.querySelector(".q-field");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "half an answer");
        field.dispatchEvent(new Event("input", { bubbles: true }));
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        document.querySelector(".hdr-back").click();
      })()`);
      await sleep(500);
      await openRow("s-keys");
      const kept = await run(`document.querySelector(".q-field")?.value ?? null`);
      expect("question draft: kept when the room is left at once", kept === "half an answer", kept);

      // An answered question says what was asked.
      await go("/room/s-models?demo=1");
      await setSession("s-models", `(session) => ({ pendingExtensionUiRequest: undefined, messages: session.messages.map((message) => message.kind === "agent_question" ? { ...message, question: { ...message.question, description: "[report](/tmp/report.md)" }, answerRows: [{ label: "", value: "gpt-5-codex" }] } : message) })`);
      await sleep(300);
      const folded = await run(`document.querySelector(".q-bubble.is-closed").innerText`);
      await run(`document.querySelector(".q-bubble.is-closed .q-collapse").click()`);
      await sleep(200);
      const unfolded = await run(`document.querySelector(".q-bubble.is-closed").innerText`);
      const fileLink = await run(`document.querySelector(".q-bubble.is-closed .md-file-link")?.textContent ?? null`);
      expect("answered question: a file named in it still opens", fileLink === "report", fileLink);
      expect("answered question: folded it names the answer", folded.includes("gpt-5-codex") && !folded.includes("어떤 모델로 돌릴까요?"), folded);
      expect("answered question: opened it says what was asked, and the answer once", unfolded.includes("어떤 모델로 돌릴까요?") && unfolded.split("gpt-5-codex").length === 2, unfolded);

      // Days: a heading for a screen reader, between turns and not inside one that ran past midnight.
      await setSession("s-models", `() => {
        const at = (days, hour) => { const day = new Date(); day.setDate(day.getDate() - days); day.setHours(hour, 0, 0, 0); return day.toISOString(); };
        return { pendingExtensionUiRequest: undefined, messages: [
          { id: "n1", kind: "user_text", text: "하나", createdAt: at(3, 23) }, { id: "n2", kind: "agent_text", text: "자정 뒤", createdAt: at(2, 1) },
          { id: "n3", kind: "user_text", text: "둘", createdAt: at(2, 2) }, { id: "n4", kind: "user_text", text: "셋", createdAt: at(1, 9) },
        ] };
      }`);
      await sleep(300);
      const order = await run(`[...document.querySelectorAll(".msgs .date-divider, .msgs .bubble")].map((node) => (node.matches(".date-divider") ? "|" : node.innerText.trim())).join(" ")`);
      expect("days: a turn that ran past midnight is not divided", order === "| 하나 자정 뒤 둘 | 셋", order);
      const headings = await run(`[...document.querySelectorAll(".msgs .date-divider")].every((node) => node.getAttribute("role") === "heading" && node.getAttribute("aria-level") !== null)`);
      expect("days: a divider is a heading", headings, headings);
    }

    // Images that arrive after the room is on screen (room/image-hold.ts). The demo Mac's own journal gets them, so the room
    // opens through its normal path; the bytes come from this server, late.
    for (const anchoring of [true, false]) {
      const mode = anchoring ? "scroll anchoring on" : "scroll anchoring off";
      const TALL = "1206x2622";
      const image = (id, name) => ({ id, kind: "system", text: "", toolImage: { toolCallId: id, toolName: "read", path: `/late/${name}.svg` } });
      const text = (id, lines, kind = "agent_text") => ({ id, kind, text: Array.from({ length: lines }, (_, line) => `${id} ${line + 1}번째 줄`).join("\n\n") });
      const images = (id) => [image(`${id}-1`, `${TALL}-${id}-1`), image(`${id}-2`, `1200x300-${id}-2`), image(`${id}-3`, `${TALL}-${id}-gone`), image(`${id}-4`, `${TALL}-${id}-4`)];
      const start = async () => {
        await reset();
        await go("/?demo=1");
        await run(`globalThis.__pickyDemo.store.transport.fileUrl = (_room, path) => path`);
        if (!anchoring) await run(`document.head.append(Object.assign(document.createElement("style"), { textContent: ".room-scroll { overflow-anchor: none }" }))`);
        holdImages();
      };
      const journal = (roomId, messages, replace = false) => run(`(() => {
        const transport = globalThis.__pickyDemo.store.transport;
        const held = transport.sessions.get(${JSON.stringify(roomId)});
        const added = ${JSON.stringify(messages)}.map((message) => ({ createdAt: new Date().toISOString(), ...message }));
        held.messages = ${replace} ? added : [...held.messages, ...added];
        held.status = "completed";
        transport.revisions.set(${JSON.stringify(roomId)}, (transport.revisions.get(${JSON.stringify(roomId)}) ?? held.revision ?? 1) + 1);
      })()`);
      /** Where the row showing `needle` is, measured from the top of the room, and what the images take up. */
      const place = (needle) => run(`(() => {
        const scroll = document.querySelector(".room-scroll");
        const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes(${JSON.stringify(needle)}));
        return {
          top: Math.round(row.getBoundingClientRect().top - scroll.getBoundingClientRect().top),
          fromBottom: Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight),
          thumbs: [...document.querySelectorAll(".tool-image-thumb")].map((node) => \`\${node.offsetWidth}x\${node.offsetHeight}\`),
          newMessages: document.querySelector(".new-messages") !== null,
        };
      })()`);
      const settled = (state) => state.thumbs.length > 0 && !state.thumbs.includes("280x175");
      const held = (before, after) => settled(after) && Math.abs(after.top - before.top) <= 1;
      const release = async () => {
        const count = releaseImages();
        await sleep(600);
        return count;
      };
      const opened = async (roomId, ...messages) => {
        await journal(roomId, messages, true);
        await openRow(roomId);
      };

      // The report: images read while the user was away, then the reply the notification is about.
      await start();
      await opened("s-archive", text("먼저", 20));
      await run(`document.querySelector(".hdr-back").click()`);
      await sleep(300);
      await journal("s-archive", [...images("a"), text("결과", 40)]);
      await openRow("s-archive");
      const readBefore = await place("결과 1번째");
      const count = await release();
      const readAfter = await place("결과 1번째");
      expect(`late images, opened at the new reply (${mode}): the reply does not move`, count > 0 && Math.abs(readBefore.top - LEAD) <= 4 && held(readBefore, readAfter), { count, readBefore, readAfter });
      expect(`late images (${mode}): fitted into 280 x 220, as on the Mac`, readAfter.thumbs.join(" ") === "101x220 280x70 101x220", readAfter);

      // Reading at the end: it stays the end, and a new message still comes into view.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("b"), text("끝", 3));
      const endBefore = await place("끝 1번째");
      await release();
      const endAfter = await place("끝 1번째");
      expect(`late images, at the end (${mode}): still at the end`, endBefore.fromBottom <= 1 && settled(endAfter) && Math.abs(endAfter.fromBottom) <= 1, { endBefore, endAfter });

      // Screenshots sent with a message: no size in the journal, and gone from the Mac's temporary folder.
      const shots = (id) => ({ ...text(id, 1, "user_text"), screenContext: { source: "text", screenshots: [
        { path: `/late/1512x982-${id}-gone.svg`, label: "screen1" }, { path: `/late/1512x982-${id}.svg`, label: "screen2" } ] } });
      const allGone = (id) => ({ ...text(id, 1, "user_text"), screenContext: { source: "text", screenshots: [{ path: `/late/1512x982-${id}-gone.svg`, label: "screen1", widthInPixels: 1512, heightInPixels: 982 }] } });

      // Scrolled up to older text with an image cut by the top edge, others above and below.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("c"), shots("화면"), allGone("없음"), text("중간", 12), ...images("d"), text("나중", 30));
      await run(`(() => { const scroll = document.querySelector(".room-scroll"); const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes("중간 1번째")); scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 90; })()`);
      await sleep(300);
      const upBefore = await place("중간 1번째");
      await release();
      const upAfter = await place("중간 1번째");
      expect(`late images, scrolled up (${mode}): the text being read does not move`, upBefore.top === 90 && held(upBefore, upAfter), { upBefore, upAfter });
      const shotRows = await run(`[...document.querySelectorAll(".screen-context")].map((row) => [...row.querySelectorAll("img")].map((image) => image.offsetHeight))`);
      expect(`late screenshots (${mode}): the one that came shows at its size, the gone ones leave`, JSON.stringify(shotRows) === "[[86]]", shotRows);
      const append = (id) => run(`(() => { const room = globalThis.__pickyDemo.store.runtime("s-archive"); const { session } = room.value; room.value = { ...room.value, session: { ...session, revision: session.revision + 1, messages: [...session.messages, { id: "${id}", kind: "agent_text", text: "${id}", createdAt: new Date().toISOString() }] } }; })()`);
      await append("later");
      await sleep(200);
      const upLater = await place("중간 1번째");
      expect(`late images, then a new message while scrolled up (${mode}): not pulled down, offered as new`, upLater.newMessages && Math.abs(upLater.top - upBefore.top) <= 1, upLater);

      // Images on screen above the text being read, arriving one by one: the text stays, not an image that has settled.
      const scrollTo = async (needle, top) => {
        await run(`(() => { const scroll = document.querySelector(".room-scroll"); const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes(${JSON.stringify(needle)})); scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - ${top}; })()`);
        await sleep(300);
      };
      for (const order of ["top first", "bottom first"]) {
        await start();
        const id = order === "top first" ? "g" : "h";
        const names = [`${TALL}-${id}-1`, `1200x300-${id}-2`, `${TALL}-${id}-3`, `1200x300-${id}-4`];
        await opened("s-archive", text("먼저", 20), ...names.map((name) => image(name, name)), text("중간", 30), text("나중", 30));
        await scrollTo("중간 1번째", 300);
        const before = await place("중간 1번째");
        const steps = [];
        for (const name of order === "top first" ? names : names.toReversed()) {
          const answered = releaseImage(name);
          await sleep(250);
          steps.push({ name, answered, top: (await place("중간 1번째")).top });
        }
        const after = await place("중간 1번째");
        expect(
          `late images one by one above the text being read, ${order} (${mode}): the text does not move`,
          before.top === 300 && steps.every(({ answered, top }) => answered && Math.abs(top - before.top) <= 1) && held(before, after),
          { before, steps, after },
        );
      }

      // A room being scrolled keeps its sizes until the scroll ends, so nothing fights the finger.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("e"), text("중간", 30), text("나중", 30));
      await run(`(() => { const scroll = document.querySelector(".room-scroll"); const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes("중간 1번째")); scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 90; })()`);
      await sleep(300);
      await run(`(() => { globalThis.__steps = 0; globalThis.__scrolling = setInterval(() => { document.querySelector(".room-scroll").scrollTop += 1; globalThis.__steps += 1; }, 16); })()`);
      await sleep(100);
      const movingBefore = await run(`document.querySelector(".room-scroll").scrollHeight`);
      await release();
      const moving = await run(`(() => { clearInterval(globalThis.__scrolling); return { height: document.querySelector(".room-scroll").scrollHeight, steps: globalThis.__steps }; })()`);
      const stopBefore = await place("중간 1번째");
      await sleep(500);
      const stopAfter = await place("중간 1번째");
      expect(`late images while scrolling (${mode}): no size changes until it stops, then the text holds`, moving.steps > 10 && moving.height === movingBefore && held(stopBefore, stopAfter), { movingBefore, moving, stopBefore, stopAfter });

      // A finger resting on the room holds it too, even when the row under it is redrawn away before it lifts.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("f"), text("중간", 30));
      await run(`(() => {
        const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes("중간 1번째"));
        globalThis.__finger = new Touch({ identifier: 1, target: row });
        row.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [__finger], changedTouches: [__finger] }));
      })()`);
      await release();
      const resting = await place("중간 1번째");
      await run(`__finger.target.dispatchEvent(new TouchEvent("touchend", { bubbles: false, touches: [], changedTouches: [__finger] }))`);
      await sleep(400);
      const lifted = await place("중간 1번째");
      expect(`late images under a resting finger (${mode}): sizes wait for it to lift`, resting.thumbs.every((size) => size === "280x175") && settled(lifted), { resting, lifted });

      // Two fingers, one of them on the composer: only the one in the room holds it.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("i"), text("중간", 30));
      await run(`(() => {
        const row = [...document.querySelectorAll(".msgs > *")].find((node) => node.textContent.includes("중간 1번째"));
        const composer = document.querySelector(".composer-editor");
        const inRoom = new Touch({ identifier: 1, target: row });
        const outside = new Touch({ identifier: 2, target: composer });
        row.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [inRoom], changedTouches: [inRoom] }));
        composer.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [inRoom, outside], changedTouches: [outside] }));
        globalThis.__liftFromRoom = () => row.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [outside], changedTouches: [inRoom] }));
      })()`);
      await release();
      const bothDown = await place("중간 1번째");
      await run(`__liftFromRoom()`);
      await sleep(400);
      const outsideDown = await place("중간 1번째");
      expect(`late images, a finger left on the composer (${mode}): sizes wait only for the one in the room`, bothDown.thumbs.every((size) => size === "280x175") && settled(outsideDown), { bothDown, outsideDown });

      // A short question above the image stays on screen too: the reply being read is what holds, not the question.
      for (const [shape, name] of [["tall", `${TALL}-short`], ["wide", "1200x300-short"]]) {
        await start();
        await opened("s-archive", text("먼저", 20), text("질문", 1, "user_text"), image("short", name), text("중간", 30));
        await scrollTo("중간 1번째", 270);
        await sleep(300);
        const questionTop = (await place("질문 1번째")).top;
        const before = await place("중간 1번째");
        await release();
        const after = await place("중간 1번째");
        expect(`late ${shape} image between a short question and the reply (${mode}): the reply does not move`, questionTop > 0 && before.top === 270 && held(before, after), { questionTop, before, after });
      }

      // An image without a size of its own changes nothing: what was measured for it must not move the room at a later redraw.
      await start();
      await run(`(() => {
        const main = globalThis.__pickyDemo.store.transport.main;
        const words = (id, lines) => ({ id, role: "assistant", createdAt: new Date().toISOString(), text: Array.from({ length: lines }, (_, line) => id + " " + (line + 1) + "번째 줄").join("\\n\\n") });
        main.busy = false;
        main.messages = [words("먼저", 20), { ...words("none", 0), image: { path: "/late/0x0-none.svg", toolName: "read" } }, words("끝", 40)];
      })()`);
      await openRow("main");
      await release();
      const natural = await run(`(({ complete, naturalWidth }) => ({ complete, naturalWidth }))(document.querySelector(".tool-image-thumb img") ?? {})`);
      await scrollTo("끝 1번째", 90);
      await sleep(300);
      await run(`globalThis.__pickyDemo.control.showMainActivity({ kind: "thinking", updatedAt: new Date().toISOString() })`);
      await sleep(300);
      const sizeless = await place("끝 1번째");
      expect(`late image without a size (${mode}): a later redraw leaves the room where it was scrolled`, natural.complete && natural.naturalWidth === 0 && sizeless.top === 90, { natural, sizeless });

      // A reply being written keeps scrolling the room to its end; the images do not wait for it to finish.
      await start();
      await opened("s-archive", text("먼저", 20), ...images("g"), text("끝", 3));
      await run(`(() => {
        const scroll = document.querySelector(".room-scroll");
        scroll.scrollTop -= 40;
        const room = globalThis.__pickyDemo.store.runtime("s-archive");
        let line = 0;
        globalThis.__writing = setInterval(() => {
          const { session } = room.value;
          line += 1;
          room.value = { ...room.value, session: { ...session, revision: session.revision + 1, messages: session.messages.map((message) => (message.id === "끝" ? { ...message, text: message.text + "\\n\\n더 " + line } : message)) } };
        }, 80);
      })()`);
      await sleep(300);
      await release();
      const writing = await place("끝 1번째");
      await run(`clearInterval(globalThis.__writing)`);
      expect(`late images while a reply is written at the end (${mode}): sized before it ends, still at the end`, settled(writing) && Math.abs(writing.fromBottom) <= 80, writing);

      // The Picky room has no reading position: it opens at its end, and holds its place when scrolled up.
      const openMain = async () => {
        await start();
        await run(`(() => {
          const main = globalThis.__pickyDemo.store.transport.main;
          const at = new Date().toISOString();
          const image = (name) => ({ id: name, role: "assistant", text: "", createdAt: at, image: { path: "/late/" + name + ".svg", toolName: "read" } });
          const words = (id, lines) => ({ id, role: "assistant", createdAt: at, text: Array.from({ length: lines }, (_, line) => id + " " + (line + 1) + "번째 줄").join("\\n\\n") });
          main.busy = false;
          main.messages = [words("먼저", 20), image("${TALL}-m1"), image("${TALL}-m2"), words("중간", 30), image("${TALL}-m3"), words("끝", 3)];
        })()`);
        await openRow("main");
      };
      await openMain();
      const mainEnd = await place("끝 1번째");
      await release();
      const mainEndAfter = await place("끝 1번째");
      expect(`late images, Picky room at its end (${mode}): still at the end`, mainEnd.fromBottom <= 80 && settled(mainEndAfter) && Math.abs(mainEndAfter.fromBottom - mainEnd.fromBottom) <= 1, { mainEnd, mainEndAfter });
      await openMain();
      await scrollTo("중간 1번째", 90);
      const mainUp = await place("중간 1번째");
      await release();
      const mainUpAfter = await place("중간 1번째");
      expect(`late images, Picky room scrolled up (${mode}): the text being read does not move`, mainUp.top === 90 && held(mainUp, mainUpAfter), { mainUp, mainUpAfter });
    }

    // Both the settings action and the launch answer must work without a socket revoke event.
    await go("/settings?demo=1");
    const seedDrafts = `localStorage.setItem("picky.draft.main", "private"); localStorage.setItem("picky.captureDraft", "private")`;
    const forgotten = `!!document.querySelector("#pair-code") && !localStorage.getItem("picky.draft.main") && !localStorage.getItem("picky.captureDraft")`;
    await run(seedDrafts);
    await run(`[...document.querySelectorAll(".settings-action.destructive")].at(-1).click()`);
    await sleep(200);
    await run(`document.querySelector(".dialog .secondary-button.destructive").click()`);
    await sleep(300);
    expect("phone disconnect: both drafts gone at the pairing screen", await run(forgotten), {});
    await reset();
    await run(seedDrafts);
    await run(`__pickyDemo.openOfflineCache().saveRoomList({ deviceId: "old", savedAt: Date.now(), rooms: [], groups: [], folders: { pinned: [], recent: [] } })`);
    const localOpen = await tab.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `const realFetch = window.fetch; window.fetch = (url, init) => url === "/api/me"
        ? new Promise(done => { window.answerMe = () => done(Response.json({ paired: true, device: { id: "new", name: "Mac" }, insecure: true })); })
        : realFetch(url, init);`,
    });
    await go("/room/main");
    const beforeSwitch = await run(`document.querySelector(".composer-editor")?.value`);
    await run("window.answerMe()");
    await sleep(500);
    const clearedOnDeviceChange = await run(`document.querySelector(".composer-editor")?.value === "" && !localStorage.getItem("picky.captureDraft")`);
    expect("local open with a new device: no old text in the mounted composer or capture", beforeSwitch === "private" && clearedOnDeviceChange, { beforeSwitch, clearedOnDeviceChange });
    await tab.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: localOpen.identifier });
    await reset();
    await run(seedDrafts);
    await tab.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `const realFetch = window.fetch; window.fetch = (url, init) => url === "/api/me"
        ? Promise.resolve(Response.json({ paired: false, insecure: false })) : realFetch(url, init);`,
    });
    await go("/");
    expect("revoked while closed: launch discards both drafts before pairing", await run(forgotten), {});

    // Last: the connection drops and comes back, and nothing on screen moves. Its many page loads fill the tab's history, whose
    // length the back checks above count.
    await reset();
    const userAgent = await run(`navigator.userAgent`);
    const setLanguage = async (language) => {
      await tab.send("Emulation.setUserAgentOverride", { userAgent, acceptLanguage: language, platform: "MacIntel" });
    };
    await checkConnectionFlow({ go, run, control, expect, sleep, type: TYPE_COMPOSER, wide: DESKTOP, setLanguage });
  } finally {
    server.close();
    await tab?.close();
    if (!demo) rmSync(siteDir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    console.error(`${failures.length} room flow expectation(s) failed.`);
    process.exit(1);
  }
}

await main();
