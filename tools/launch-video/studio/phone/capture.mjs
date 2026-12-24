#!/usr/bin/env node
// Film B (feature films, "견적서 비교하는 법", bars 15-18): the phone screens where the
// user answers a Pickle's question away from the Mac. Captures the REAL production
// remote PWA (web/phone) in its built-in `?demo=1` mode with the demo data swapped for
// the one Pickle of the shoot.
//
//   node tools/launch-video/studio/phone/capture.mjs                 Korean (copy.ko.json)
//   node tools/launch-video/studio/phone/capture.mjs --lang en       English (copy.en.json); FILM_LANG=en works too
//   node tools/launch-video/studio/phone/capture.mjs --keep-work     keep the temp builds
//   node tools/launch-video/studio/phone/capture.mjs --lang en --take take.json
//
// The sample text lives in copy.<lang>.json next to this file. Edit it and run again. `--take <file>`
// does both in one command: the file is JSON with only the keys a shoot changed, usually
//   { "instruction": "...", "progress": "...", "main": { "user": "...", "assistant": "..." } }
// (any key copy.<lang>.json already has may appear; nested objects are merged key by key). It is
// merged into copy.<lang>.json, written back, and the six screens are captured from the result.
// The browser's language is the copy's `langTag`, so the PWA's own labels follow the language.
//
// Method (same as tools/product-content/pwa/capture.mjs, which this does not import
// because that script runs on load; the parts below are taken from it):
//   The DATA module `web/phone/src/demo/fixtures.ts` is replaced at BUILD time through an
//   esbuild onLoad override, plus one answer in `src/demo/demo-answers.ts` (the quotes
//   folder is not a git repository, so `session.gitSummary` answers what the Host answers
//   then). App code, CSS, components, labels and layout are the untouched production
//   sources. Nothing in the DOM is edited after render, no UI is drawn, nothing is hidden.
//   Choices are made by clicking the page through CDP (Input.dispatchMouseEvent).
//
// Three builds, data only:
//   waiting        the Pickle waits on its question  -> phone-rooms, phone-question,
//                                                        phone-picked-incl, phone-picked-excl
//   answered-incl  the same Pickle after the answer  -> phone-answered-incl
//   answered-excl                                     -> phone-answered-excl
//   The demo transport's `session.answer` clears the question and sets the Pickle running,
//   but it does not record the answer on the question message the way the daemon does
//   (session-supervisor.ts performAnswerExtensionUi -> recordExtensionAnswer), so the
//   bubble would fold to a one-line "answered" row the real app does not show for an
//   askUserQuestion. The answered screens are therefore separate data builds carrying the
//   daemon's answered shape (answerRows + answerValues). The demo's own result after
//   clicking Send is kept as a diagnostic under build/launch-video/phone/diagnostic/.
//
// Output:
//   tools/launch-video/public/shots/<lang>/features/b-render/phone-*.png   402x778 CSS px @3x (1206x2334), dark
//   build/launch-video/phone[/en]/manifest.json                            checks, element positions, hashes
//   build/launch-video/phone[/en]/fixtures/*.fixtures.js                   the exact data modules bundled
//
// Safety: local server on 127.0.0.1 (random port); throwaway Chrome profile in os.tmpdir();
// every non-local request is failed at the CDP Fetch layer; Chrome and the server are torn
// down on every exit path. Never touches the real Chrome profile, Picky.app, agentd, or the network.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../../..");
const webDir = join(repoRoot, "web/phone");
const agentdDir = join(repoRoot, "agentd");
if (!existsSync(join(webDir, "build.mjs"))) throw new Error(`expected the repo root at ${repoRoot} (web/phone/build.mjs not found)`);
const args = process.argv.slice(2);
const keepWork = args.includes("--keep-work");
/** The value of `--name value` or `--name=value`. */
function option(name) {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (index < 0) return undefined;
  if (args[index].includes("=")) return args[index].slice(name.length + 1);
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}
const LANG = option("--lang") ?? process.env.FILM_LANG ?? "ko";
if (!["ko", "en"].includes(LANG)) throw new Error(`--lang is ko or en, not ${LANG}`);
const takeFile = option("--take");

const shotDir = join(repoRoot, `tools/launch-video/public/shots/${LANG}/features/b-render`);
// Korean keeps the folder it always had; English writes beside it.
const workRoot = join(repoRoot, "build/launch-video/phone", ...(LANG === "ko" ? [] : [LANG]));

const requireFromAgentd = createRequire(join(agentdDir, "package.json"));
const WebSocket = requireFromAgentd("ws");
const esbuildEntry = pathToFileURL(requireFromAgentd.resolve("esbuild")).href;

const CHROME = process.env.PICKY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set PICKY_CHROME_PATH`);

const VIEWPORT = { width: 402, height: 778, deviceScaleFactor: 3 };
const HARD_TIMEOUT_MS = 300_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const copyName = `copy.${LANG}.json`;
const copyPath = join(scriptDir, copyName);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** `take` over `base`, key by key for nested objects; a key `base` lacks is a typo, not a new field. */
function mergeTake(base, take, path = "") {
  const merged = { ...base };
  for (const [key, value] of Object.entries(take)) {
    const where = path + key;
    if (!(key in base)) throw new Error(`--take: ${copyName} has no "${where}"`);
    merged[key] = isPlainObject(base[key]) && isPlainObject(value) ? mergeTake(base[key], value, `${where}.`) : value;
  }
  return merged;
}
let COPY = JSON.parse(readFileSync(copyPath, "utf8"));
if (takeFile) {
  COPY = mergeTake(COPY, JSON.parse(readFileSync(resolve(takeFile), "utf8")));
  writeFileSync(copyPath, JSON.stringify(COPY, null, 2) + "\n");
  console.log(`merged ${relative(repoRoot, resolve(takeFile))} into ${relative(repoRoot, copyPath)}`);
}
if (!COPY.langTag?.toLowerCase().startsWith(LANG)) throw new Error(`${copyName}: langTag ${COPY.langTag} is not ${LANG}`);
const [OPTION_INCL, OPTION_EXCL] = COPY.question.options;
if (COPY.question.options.length !== 2) throw new Error(`${copyName}: question.options must have exactly two entries`);
/** The quotes the Pickle read (its tool rows). copy.ko.json predates the field and keeps the Korean shoot's names. */
const QUOTE_FILES = COPY.quoteFiles ?? ["달토끼포장-견적서.md", "솜사탕패키지-견적서.md", "별사탕박스-견적서.md"];

/**
 * Text of the stock demo fixtures and of the product-content scene. None of it may be visible:
 * if it is, the data override did not apply or a demo answer leaked in.
 */
const FOREIGN = [
  "보관 플로우", "웹훅", "스테이징", "API 키", "모델 비교", "회고", "기능 플래그", "릴리즈", "알림 큐", "문서 링크",
  "HUD 렉", "문구 카탈로그", "로그 수집", "노트 앱", "CSV", "디자인 리뷰", "바탕화면", "로그인", "데모", "받아쓴",
  "실험", "/Users/you", "feat/", "출장비", "견적 A", "사진작가", "Extension UI answered",
];

/* ------------------------------------------------------ fixture module */

/**
 * The question as the daemon hands it to clients when a Pickle calls `ask_user_question`
 * with one radio question: extension-ui-bridge.ts `normalizeAskUserQuestionRequest` gives
 * every question an id (`q1` when the model sent none) and every option a value and label
 * (a plain string option becomes value = label), and `request()` wraps it as method
 * "askUserQuestion" with the tool's title. There is no top-level prompt or options.
 */
function questionRequest(createdAtExpr) {
  const q = COPY.question;
  const questions = [
    {
      id: q.id,
      type: "radio",
      prompt: q.prompt,
      options: q.options.map((label) => ({ value: label, label })),
      ...(q.allowOther === undefined ? {} : { allowOther: q.allowOther }),
    },
  ];
  return `{ id: "ext-ui-film-b-vat", sessionId: C.pickle.id, method: "askUserQuestion", title: C.question.title, questions: ${JSON.stringify(questions)}, createdAt: ${createdAtExpr}, payload: { title: C.question.title, questions: ${JSON.stringify(questions)} } }`;
}

/**
 * The replacement for web/phone/src/demo/fixtures.ts. Same exports, plain data.
 * `variant` is "waiting", "answered-incl" or "answered-excl".
 */
function fixtureModule(variant) {
  const answered = variant.startsWith("answered-") ? (variant === "answered-incl" ? OPTION_INCL : OPTION_EXCL) : null;
  return `// Generated by tools/launch-video/studio/phone/capture.mjs (variant ${variant}). Illustrative sample data.
export const DEMO_NOW = new Date();
const at = (minutesAgo) => new Date(DEMO_NOW.getTime() - minutesAgo * 60000 - 20000).toISOString();
const C = ${JSON.stringify(COPY)};
const ANSWER = ${JSON.stringify(answered)};
const M = C.minutesAgo;

const request = ${questionRequest("at(M.question)")};

// The tools the Pickle ran: three reads of the quotes, then the question tool, which ends
// with the user's answer (presence.ts never shows it as finished work).
const quoteFiles = ${JSON.stringify(QUOTE_FILES)};
const tools = [
  ...quoteFiles.map((name, index) => ({
    toolCallId: "t-read-" + index,
    name: "read",
    status: "succeeded",
    argsPreview: JSON.stringify({ path: C.pickle.cwd + "/" + name }),
    startedAt: at(M.progress + 1),
    endedAt: at(M.progress + 1),
  })),
  {
    toolCallId: "t-ask",
    name: "ask_user_question",
    status: ANSWER ? "succeeded" : "running",
    startedAt: at(M.question),
    ...(ANSWER ? { endedAt: at(0) } : {}),
  },
];

const questionMessage = {
  id: request.id,
  kind: "agent_question",
  createdAt: at(M.question),
  question: request,
  // What session-supervisor.ts performAnswerExtensionUi records once the answer is taken:
  // one row with no label for a single question, and the picked option values by question id.
  ...(ANSWER ? { answerRows: [{ label: "", value: ANSWER }], answerValues: { [C.question.id]: ANSWER } } : {}),
};

const pickle = {
  id: C.pickle.id,
  title: C.pickle.title,
  cwd: C.pickle.cwd,
  createdAt: at(M.instruction + 1),
  updatedAt: ANSWER ? at(0) : at(M.question),
  status: ANSWER ? "running" : "waiting_for_input",
  // runtime-event-handler.ts: waiting -> extensionUiWaitingSummary (prompt ?? title);
  // session-supervisor.ts: answered -> "Extension UI answered".
  lastSummary: ANSWER ? "Extension UI answered" : C.question.title,
  logs: [],
  tools,
  artifacts: [],
  changedFiles: [],
  revision: 1,
  activitySummary: { read: 3, bash: 0, edit: 0, write: 0, thinking: 2, other: 1 },
  ...(ANSWER ? {} : { pendingExtensionUiRequest: request }),
  messages: [
    { id: "b1", kind: "user_text", text: C.instruction, createdAt: at(M.instruction), originatedBy: "main_agent" },
    { id: "b2", kind: "agent_text", text: C.progress, createdAt: at(M.progress) },
    { id: "b3", kind: "user_text", text: C.followUp, createdAt: at(M.followUp), originatedBy: "user" },
    questionMessage,
  ],
};

export const demoSessions = [pickle];

export const demoGroups = [];

export const demoFolders = { pinned: [], recent: [C.pickle.cwd] };

export const demoMac = { connected: true, name: "MacBook Pro", appVersion: "0.20.8", dictation: { available: true } };

export const demoMain = {
  busy: false,
  tasks: [],
  decisions: [],
  messages: [
    { id: "mm1", role: "user", text: C.main.user, createdAt: at(M.instruction + 1) },
    { id: "mm2", role: "assistant", text: C.main.assistant, createdAt: at(M.instruction) },
  ],
};

export function demoRooms() {
  return [
    {
      id: "main",
      kind: "main",
      title: "Picky",
      status: "idle",
      preview: C.main.assistant,
      updatedAt: at(M.instruction),
      unread: false,
      pinned: true,
      archived: false,
      groupIds: [],
      pendingQuestion: false,
      backgroundTasks: 0,
    },
    {
      id: pickle.id,
      kind: "pickle",
      title: pickle.title,
      status: pickle.status,
      preview: pickle.lastSummary,
      updatedAt: pickle.updatedAt,
      // A Pickle that starts waiting is unread on the dock until opened (triggers.ts badgeCount).
      unread: !ANSWER,
      pinned: false,
      archived: false,
      groupIds: [],
      cwd: pickle.cwd,
      pendingQuestion: !ANSWER,
      backgroundTasks: 0,
    },
  ];
}

export function cloneDemoSessions() {
  return new Map(demoSessions.map((held) => [held.id, structuredClone(held)]));
}
`;
}

/* ---------------------------------------------------------- build step */

function replaceOnce(source, needle, replacement, label) {
  const first = source.indexOf(needle);
  if (first < 0 || source.indexOf(needle, first + 1) >= 0) {
    throw new Error(`web/phone changed: "${label}" must match exactly once. Update the anchors in tools/launch-video/studio/phone/capture.mjs.`);
  }
  return source.slice(0, first) + replacement + source.slice(first + needle.length);
}

function buildVariant(variant, workDir) {
  const dir = join(workDir, variant);
  mkdirSync(dir, { recursive: true });
  const fixtureSource = fixtureModule(variant);
  mkdirSync(join(workRoot, "fixtures"), { recursive: true });
  writeFileSync(join(workRoot, "fixtures", `${variant}.fixtures.js`), fixtureSource);

  let script = readFileSync(join(webDir, "build.mjs"), "utf8");
  script = script.replace(/^#!.*\n/, "");
  script = replaceOnce(script, 'import { build, context } from "esbuild";', `import { build, context } from ${JSON.stringify(esbuildEntry)};`, "esbuild import");
  script = replaceOnce(script, "const webDir = dirname(fileURLToPath(import.meta.url));", `const webDir = ${JSON.stringify(webDir)};`, "webDir");
  script = replaceOnce(script, 'const generatedDir = join(webDir, ".generated");', `const generatedDir = ${JSON.stringify(join(dir, "generated"))};`, "generatedDir");
  // The quotes folder is not a repository. The gateway answers that with this document, and the room then shows the folder name alone.
  const answers = readFileSync(join(webDir, "src/demo/demo-answers.ts"), "utf8");
  const gitAnswer = answers.match(/case "session\.gitSummary":\s*return \{[\s\S]*?\n      \};/g) ?? [];
  if (gitAnswer.length !== 1 || !gitAnswer[0].includes('kind: "summary"')) {
    throw new Error("demo-answers.ts changed: the session.gitSummary answer must match exactly once. Update tools/launch-video/studio/phone/capture.mjs.");
  }
  const answersSource = answers.replace(gitAnswer[0], 'case "session.gitSummary":\n      return { kind: "summary", error: { code: "notGitRepository" } };');
  const demoDir = JSON.stringify(join(webDir, "src/demo"));
  const plugin = `{ name: "film-b-demo-fixtures-data-override", setup(b) { b.onLoad({ filter: /[\\\\/]src[\\\\/]demo[\\\\/]fixtures\\.ts$/ }, () => ({ contents: ${JSON.stringify(fixtureSource)}, loader: "js", resolveDir: ${demoDir} })); b.onLoad({ filter: /[\\\\/]src[\\\\/]demo[\\\\/]demo-answers\\.ts$/ }, () => ({ contents: ${JSON.stringify(answersSource)}, loader: "ts", resolveDir: ${demoDir} })); } }`;
  script = replaceOnce(script, "plugins: [seamPlugin(), ...plugins],", `plugins: [seamPlugin(), ${plugin}, ...plugins],`, "app plugins");

  const tempScript = join(dir, "build-demo.mjs");
  writeFileSync(tempScript, script);
  const out = join(dir, "web");
  rmSync(out, { recursive: true, force: true });
  const log = execFileSync(process.execPath, [tempScript, "--demo", "--out", out], { cwd: repoRoot, encoding: "utf8", timeout: 120_000 });
  process.stdout.write(`[${variant}] ${log}`);

  const assets = join(out, "assets");
  const bundle = readdirSync(assets).filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(assets, file), "utf8")).join("\n");
  if (bundle.includes("PAYMENTS_WEBHOOK_2026Q4")) throw new Error(`[${variant}] original demo fixtures are still bundled; the data override did not apply`);
  if (!bundle.includes("ext-ui-film-b-vat")) throw new Error(`[${variant}] replacement fixtures are not in the bundle`);
  if (bundle.includes("feat/remote-git-summary")) throw new Error(`[${variant}] the demo's git summary is still bundled; the answer override did not apply`);
  return out;
}

/* ------------------------------------------------------- browser harness */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

const cleanups = [];
const livePids = new Set();
let cleaning = false;
async function cleanupFrom(mark) {
  for (const run of cleanups.splice(mark).reverse()) {
    try {
      await run();
    } catch {
      /* best effort */
    }
  }
}
async function cleanupAll() {
  if (cleaning) return;
  cleaning = true;
  await cleanupFrom(0);
}
process.on("exit", () => {
  for (const pid of livePids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanupAll().finally(() => process.exit(130));
  });
}
const hardTimer = setTimeout(() => {
  console.error(`hard timeout after ${HARD_TIMEOUT_MS / 1000}s`);
  cleanupAll().finally(() => process.exit(124));
}, HARD_TIMEOUT_MS);

function startServer(siteDir) {
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    let file = resolve(siteDir, "." + normalize(pathname));
    if (!file.startsWith(siteDir) || extname(file) === "") file = join(siteDir, "index.html");
    try {
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/** Opens a throwaway headless Chrome on a local copy of one build. Torn down by the caller's cleanup mark. */
async function openBrowser(siteDir) {
  const lang = COPY.langTag;
  const server = await startServer(siteDir);
  cleanups.push(() => new Promise((done) => server.close(() => done())));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profile = mkdtempSync(join(tmpdir(), "picky-film-b-phone-chrome-"));
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--hide-scrollbars",
      `--lang=${lang}`,
      `--accept-lang=${lang}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  livePids.add(chrome.pid);
  cleanups.push(async () => {
    chrome.kill("SIGTERM");
    await sleep(400);
    try {
      process.kill(chrome.pid, 0);
      chrome.kill("SIGKILL");
    } catch {
      /* exited */
    }
    livePids.delete(chrome.pid);
  });
  const debugPort = await new Promise((done, fail) => {
    let log = "";
    const timer = setTimeout(() => fail(new Error("Chrome did not print a DevTools port within 20s")), 20_000);
    chrome.once("exit", (code) => fail(new Error(`Chrome exited early (${code})`)));
    chrome.stderr.on("data", (chunk) => {
      log = (log + chunk).slice(-4000);
      const match = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        done(Number(match[1]));
      }
    });
  });

  const version = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then((r) => r.json());
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
  const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  cleanups.push(() => socket.close());
  await new Promise((done, fail) => socket.once("open", done).once("error", fail));

  let nextId = 1;
  const pending = new Map();
  const blocked = [];
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      const id = nextId++;
      pending.set(id, { done, fail });
      socket.send(JSON.stringify({ id, method, params }));
    });
  socket.on("message", (data) => {
    const message = JSON.parse(data.toString());
    if (message.id !== undefined) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      message.error ? entry.fail(new Error(`${message.error.message}`)) : entry.done(message.result);
      return;
    }
    if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params;
      const url = request.url;
      const local = url.startsWith(`${origin}/`) || url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank";
      if (local) send("Fetch.continueRequest", { requestId }).catch(() => {});
      else {
        blocked.push(url);
        send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
      }
    }
  });

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(`page script failed: ${result.exceptionDetails.text} ${JSON.stringify(result.exceptionDetails.exception?.description ?? "")}`);
    return result.result.value;
  };
  const waitFor = async (expression, label, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression).catch(() => false)) return;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${label}`);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await send("Emulation.setDeviceMetricsOverride", {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    deviceScaleFactor: VIEWPORT.deviceScaleFactor,
    mobile: true,
    screenWidth: VIEWPORT.width,
    screenHeight: 874,
  });
  await send("Emulation.setLocaleOverride", { locale: lang }).catch(() => {});
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });

  async function open(path, ready) {
    await send("Page.navigate", { url: `${origin}${path}` });
    await waitFor("Boolean(document.querySelector('#app')?.children.length)", `PWA render at ${path}`);
    await waitFor(ready, `content at ${path}`);
    await evaluate("document.fonts ? document.fonts.ready.then(() => true) : true");
    await sleep(1200);
  }

  /** A real tap: mouse press and release at the centre of the element the expression returns. */
  async function click(elementExpression, label) {
    const box = await evaluate(`(() => { const el = ${elementExpression}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom }; })()`);
    if (!box) throw new Error(`nothing to click for ${label}`);
    if (box.top < 0 || box.bottom > VIEWPORT.height) throw new Error(`${label} is not fully on screen (${box.top}-${box.bottom}); shorten the copy instead of scrolling`);
    const hit = await evaluate(`(() => { const el = ${elementExpression}; const top = document.elementFromPoint(${box.x}, ${box.y}); return Boolean(top && (el === top || el.contains(top))); })()`);
    if (!hit) throw new Error(`${label} is covered at its centre`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
    }
    await sleep(700);
    return { x: Math.round(box.x), y: Math.round(box.y) };
  }

  async function screenshot() {
    return Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");
  }

  return { version, blocked, evaluate, waitFor, open, click, screenshot };
}

/* ------------------------------------------------------------ checks */

/** Element positions in CSS px, viewport coordinates, plus the visible text and question state. */
const INSPECT = `(() => {
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) }; };
  const covered = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const pts = [[r.left + 8, r.top + 4], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 8, r.bottom - 4]];
    return pts.every(([x, y]) => { if (y < 0 || y > innerHeight) return false; const top = document.elementFromPoint(x, y); return Boolean(top && (el === top || el.contains(top))); }); };
  const bubble = document.querySelector('.q-bubble');
  const followUp = [...document.querySelectorAll('.bubble--user')].find((el) => el.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(COPY.followUp)}));
  const options = bubble ? [...bubble.querySelectorAll('.q-opt')].map((el) => ({ label: el.querySelector('.q-opt-label')?.innerText, checked: el.getAttribute('aria-checked'), rect: rect(el) })) : [];
  const submit = bubble?.querySelector('.q-btn.is-primary') ?? null;
  const presence = document.querySelector('.presence, [class*="presence-row"], .row--presence');
  return {
    language: navigator.language,
    htmlLang: document.documentElement.lang,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
    text: document.body.innerText,
    attrs: [...document.querySelectorAll('[placeholder],[aria-label],[title],[alt]')].flatMap((el) => ['placeholder', 'aria-label', 'title', 'alt'].map((name) => el.getAttribute(name)).filter(Boolean)),
    question: bubble ? { className: bubble.className, rect: rect(bubble), fullyVisible: covered(bubble) && bubble.getBoundingClientRect().bottom <= innerHeight } : null,
    options,
    submit: submit ? { label: submit.innerText.trim(), disabled: submit.disabled, rect: rect(submit), visible: covered(submit) } : null,
    followUp: followUp ? { rect: rect(followUp), visible: covered(followUp) } : null,
    presence: presence ? { text: presence.innerText.trim(), rect: rect(presence) } : null,
    roomRows: [...document.querySelectorAll('.room-row')].map((el) => ({ text: el.innerText.replace(/\\s+/g, ' ').trim(), className: el.className, rect: rect(el) })),
  };
})()`;

function norm(text) {
  return text.replace(/\s+/g, " ").trim();
}

function checkPage(page, required, extra) {
  const visible = norm(`${page.text}\n${page.attrs.join("\n")}`);
  const checks = {
    language: page.language.toLowerCase().startsWith(LANG) && page.htmlLang === LANG,
    // The English screens may not show a single Hangul letter (text, placeholders, labels).
    ...(LANG === "ko" ? {} : { noHangul: !/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/.test(visible) }),
    dark: page.dark,
    missingText: required.filter((text) => !visible.includes(norm(text))),
    foreignText: FOREIGN.filter((text) => visible.includes(text)),
    ...extra,
  };
  const failures = Object.entries(checks).filter(([key, value]) => (Array.isArray(value) ? value.length > 0 : value !== true && !["missingText", "foreignText"].includes(key)));
  checks.pass = failures.length === 0;
  checks.failures = failures.map(([key]) => key);
  return checks;
}

async function writeShot(browser, name, page, checks, how, extraFile) {
  const png = await browser.screenshot();
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const dimensionsMatch = width === VIEWPORT.width * VIEWPORT.deviceScaleFactor && height === VIEWPORT.height * VIEWPORT.deviceScaleFactor;
  if (!dimensionsMatch) {
    checks.pass = false;
    checks.failures.push("dimensions");
  }
  const file = extraFile ?? join(shotDir, `${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png);
  console.log(`${checks.pass ? "ok  " : "FAIL"} ${relative(repoRoot, file)} ${width}x${height}`);
  if (!checks.pass) console.error(JSON.stringify({ failures: checks.failures, missing: checks.missingText, foreign: checks.foreignText }));
  return {
    name,
    file: relative(repoRoot, file),
    pixels: `${width}x${height}`,
    sha256: createHash("sha256").update(png).digest("hex"),
    how,
    positions: { question: page.question, options: page.options, submit: page.submit, followUp: page.followUp, presence: page.presence, roomRows: page.roomRows },
    checks,
  };
}

/* ------------------------------------------------------------ scenes */

const ROOM = `/room/${encodeURIComponent(COPY.pickle.id)}?demo=1`;
const optionEl = (label) => `[...document.querySelectorAll('.q-bubble .q-opt')].find((el) => el.querySelector('.q-opt-label')?.innerText.trim() === ${JSON.stringify(label)})`;
const SUBMIT_EL = `document.querySelector('.q-bubble .q-btn.is-primary')`;
const ROOM_READY = "Boolean(document.querySelector('.q-bubble'))";
const questionTexts = [COPY.pickle.title, COPY.question.title, COPY.question.prompt, OPTION_INCL, OPTION_EXCL, COPY.followUp];

async function withBrowser(siteDir, run) {
  const mark = cleanups.length;
  try {
    const browser = await openBrowser(siteDir);
    const shots = await run(browser);
    return { chrome: browser.version.Browser, blockedExternalRequests: browser.blocked, shots };
  } finally {
    await cleanupFrom(mark);
  }
}

function optionState(page) {
  return Object.fromEntries(page.options.map((option) => [option.label, option.checked]));
}

async function captureWaiting(siteDir) {
  return withBrowser(siteDir, async (browser) => {
    const shots = [];

    await browser.open("/?demo=1", "document.querySelectorAll('.room-row').length >= 2");
    let page = await browser.evaluate(INSPECT);
    shots.push(await writeShot(browser, "phone-rooms", page, checkPage(page, [COPY.pickle.title, "Picky"], { twoRooms: page.roomRows.length === 2 }), "opened /?demo=1"));

    for (const [label, suffix] of [[OPTION_INCL, "incl"], [OPTION_EXCL, "excl"]]) {
      // A fresh load each time: drafts live in memory only, so nothing carries over.
      await browser.open(ROOM, ROOM_READY);
      page = await browser.evaluate(INSPECT);
      const untouched = optionState(page);
      const fresh = {
        questionVisible: page.question?.fullyVisible === true,
        followUpVisible: page.followUp?.visible === true,
        twoOptions: page.options.length === 2,
        nothingPicked: page.options.every((option) => option.checked === "false"),
        submitDisabled: page.submit?.disabled === true,
      };
      if (suffix === "incl") {
        shots.push(await writeShot(browser, "phone-question", page, checkPage(page, questionTexts, fresh), `opened ${ROOM}`));
      } else if (!Object.values(fresh).every(Boolean)) {
        throw new Error(`room did not open in the untouched state before picking ${label}: ${JSON.stringify(untouched)}`);
      }

      const at = await browser.click(optionEl(label), `option ${label}`);
      page = await browser.evaluate(INSPECT);
      const picked = page.options.find((option) => option.label === label);
      const other = page.options.find((option) => option.label !== label);
      shots.push(
        await writeShot(
          browser,
          `phone-picked-${suffix}`,
          page,
          checkPage(page, questionTexts, {
            questionVisible: page.question?.fullyVisible === true,
            pickedChecked: picked?.checked === "true",
            otherUnchecked: other?.checked === "false",
            submitEnabled: page.submit?.disabled === false,
            stillWaiting: page.question?.className.includes("is-answered") === false,
          }),
          `opened ${ROOM}, tapped "${label}" at (${at.x}, ${at.y})`,
        ),
      );

      if (suffix === "excl") {
        // Diagnostic only: what demo mode itself does after Send. Not a deliverable (see the head comment).
        const sent = await browser.click(SUBMIT_EL, "send");
        await sleep(1200);
        page = await browser.evaluate(INSPECT);
        shots.push(
          await writeShot(
            browser,
            "demo-after-send",
            page,
            { pass: true, failures: [], note: "diagnostic: demo transport result after Send, not the daemon's answered shape" },
            `then tapped send at (${sent.x}, ${sent.y})`,
            join(workRoot, "diagnostic", "demo-after-send.png"),
          ),
        );
      }
    }
    return shots;
  });
}

async function captureAnswered(siteDir, label, suffix) {
  return withBrowser(siteDir, async (browser) => {
    await browser.open(ROOM, ROOM_READY);
    const page = await browser.evaluate(INSPECT);
    const picked = page.options.find((option) => option.label === label);
    const other = page.options.find((option) => option.label !== label);
    const checks = checkPage(page, [COPY.pickle.title, COPY.question.title, COPY.question.prompt, OPTION_INCL, OPTION_EXCL, COPY.followUp], {
      answeredForm: page.question?.className.includes("is-answered") === true,
      questionVisible: page.question?.fullyVisible === true,
      pickedChecked: picked?.checked === "true",
      otherUnchecked: other?.checked === "false",
      noSubmit: page.submit === null,
      working: page.presence !== null,
    });
    return [await writeShot(browser, `phone-answered-${suffix}`, page, checks, `answered-${suffix} data build, opened ${ROOM}`)];
  });
}

/* ---------------------------------------------------------------- main */

let failed = false;
const workDir = join(workRoot, ".work");
try {
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  if (!keepWork) cleanups.push(() => rmSync(workDir, { recursive: true, force: true }));

  const sites = {};
  for (const variant of ["waiting", "answered-incl", "answered-excl"]) sites[variant] = buildVariant(variant, workDir);

  const runs = [
    await captureWaiting(sites.waiting),
    await captureAnswered(sites["answered-incl"], OPTION_INCL, "incl"),
    await captureAnswered(sites["answered-excl"], OPTION_EXCL, "excl"),
  ];
  const shots = runs.flatMap((run) => run.shots);
  failed = shots.some((shot) => !shot.checks.pass);
  const blocked = runs.flatMap((run) => run.blockedExternalRequests);
  if (blocked.length > 0) console.warn("blocked external requests:", blocked);

  let head = "unknown";
  try {
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    /* not fatal */
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    repoHead: head,
    script: "tools/launch-video/studio/phone/capture.mjs",
    copy: relative(repoRoot, copyPath),
    lang: LANG,
    viewport: { cssPixels: `${VIEWPORT.width}x${VIEWPORT.height}`, deviceScaleFactor: VIEWPORT.deviceScaleFactor, colorScheme: "dark" },
    chrome: runs[0].chrome,
    blockedExternalRequests: blocked,
    shots,
    allChecksPassed: !failed,
  };
  writeFileSync(join(workRoot, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`manifest: ${relative(repoRoot, join(workRoot, "manifest.json"))}`);
  console.log(failed ? "RESULT: checks failed, see manifest.json" : "RESULT: all checks passed");
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  clearTimeout(hardTimer);
  await cleanupAll();
}
process.exit(failed ? 1 : 0);
