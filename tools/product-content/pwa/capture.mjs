#!/usr/bin/env node
// Captures the REAL production remote PWA (web/phone) in its built-in `?demo=1`
// mode, with the demo conversation swapped for the "quote comparison" scene.
//
//   node tools/product-content/pwa/capture.mjs
//   node tools/product-content/pwa/capture.mjs --question=confirm
//   node tools/product-content/pwa/capture.mjs --keep-work
//
// What is replaced, and when:
//   The DATA module `web/phone/src/demo/fixtures.ts`, at BUILD time, through an
//   esbuild onLoad override, and one answer in `src/demo/demo-answers.ts`: the demo says
//   every Pickle sits in a git repository on a feature branch, which is wrong for a folder
//   of quotes, so that one answer becomes the Host's "not a git repository". The app code, CSS, components, labels and layout are the
//   untouched production sources. Nothing in the DOM is edited after render, no UI is
//   drawn, and nothing is hidden. The temp build script is a copy of web/phone/build.mjs
//   with four anchored substitutions (esbuild path, webDir, generatedDir, one plugin);
//   each substitution must match exactly once or the script stops.
//
// Output (all under build/product-content/pwa, or $PICKY_PRODUCT_CONTENT_OUT/pwa):
//   ko/pwa-rooms-dark.png, ko/pwa-room-quote-dark.png
//   en/pwa-rooms-dark.png, en/pwa-room-quote-dark.png     402x778 CSS px @3x (1206x2334)
//   fixtures/{ko,en}.fixtures.js                          the exact data module that was bundled
//   manifest.json                                         what ran, checks, hashes, conditions
//
// Safety: local server on 127.0.0.1 (random port); throwaway Chrome profile in os.tmpdir();
// every non-local request is failed at the CDP Fetch layer; Chrome and the server are torn
// down on every exit path (finally, signals, hard timeout). Never touches the real Chrome
// profile, Picky.app, agentd, or the network.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");
// Generated captures stay out of the source tree. The Swift renderer reads them from here.
const outRoot = resolve(process.env.PICKY_PRODUCT_CONTENT_OUT ?? join(repoRoot, "build/product-content"), "pwa");
const webDir = join(repoRoot, "web/phone");
const agentdDir = join(repoRoot, "agentd");
if (!existsSync(join(webDir, "build.mjs"))) throw new Error(`expected the repo root at ${repoRoot} (web/phone/build.mjs not found)`);

const args = process.argv.slice(2);
const keepWork = args.includes("--keep-work");
const questionArg = args.find((arg) => arg.startsWith("--question="))?.split("=")[1] ?? "select";
if (!["select", "confirm"].includes(questionArg)) throw new Error("--question must be select or confirm");

const requireFromAgentd = createRequire(join(agentdDir, "package.json"));
const WebSocket = requireFromAgentd("ws");
const esbuildEntry = pathToFileURL(requireFromAgentd.resolve("esbuild")).href;

const CHROME = process.env.PICKY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set PICKY_CHROME_PATH`);

const VIEWPORT = { width: 402, height: 778, deviceScaleFactor: 3 };
const SHOTS = [
  { name: "pwa-rooms-dark.png", path: "/?demo=1", ready: "document.querySelectorAll('.room-row').length >= 4" },
  { name: "pwa-room-quote-dark.png", path: "/room/s-deploy?demo=1", ready: "Boolean(document.querySelector('.q-bubble'))" },
];
const HARD_TIMEOUT_MS = 240_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/* ---------------------------------------------------------------- copy */

const COPY = {
  ko: {
    langTag: "ko-KR",
    main: { user: "오늘 오후 일정 알려 줘", assistant: "오후 3시에 사진작가 미팅이 있어요.", preview: "오후 3시에 사진작가 미팅이 있어요." },
    quote: {
      title: "견적 비교",
      ask: "견적서 두 개의 추가 비용을 비교해줘",
      answer:
        "두 견적 모두 부가세가 포함된 금액이에요. 기본 금액만 보면 견적 A가 30,000원 더 저렴하지만, 서울 출장비를 넣으면 순서가 바뀌어요.\n\n" +
        "금액은 원화 기준이에요.\n\n| 항목 | A | B |\n|---|---|---|\n" +
        "| 촬영비 | 300,000 | 330,000 |\n" +
        "| 서울 출장비 | 50,000 | 포함 |\n" +
        "| 포함된 수정 | 1회 | 2회 |\n" +
        "| 두 번째 수정 | 30,000 | 포함 |",
      answerSnippet: "두 견적 모두 부가세가 포함된 금액이에요",
      questionTitle: "출장비도 포함해서 비교할까요?",
      questionPrompt: "견적 A에만 서울 출장비 50,000원이 따로 붙어 있어요.",
      options: ["포함", "제외"],
    },
    notes: { title: "회의록 요약", ask: "오늘 회의 녹취를 요약해 줘", summary: "녹취에서 결정 사항을 뽑는 중", answer: "녹취에서 결정 사항부터 뽑고 있어요." },
    trip: { title: "제주 여행 일정", ask: "제주 3박 4일 일정 짜 줘", summary: "3박 4일 일정을 정리했어요", answer: "3박 4일 일정을 날짜별로 정리했어요." },
    receipts: { title: "영수증 정리", ask: "이번 달 영수증 정리해 줘", summary: "영수증을 항목별로 나눴어요", answer: "이번 달 영수증을 항목별로 나눴어요." },
  },
  en: {
    langTag: "en-US",
    main: { user: "What's on my calendar this afternoon?", assistant: "You have a call with the photographer at 3 PM.", preview: "You have a call with the photographer at 3 PM." },
    quote: {
      title: "Quote comparison",
      ask: "Compare the extra costs in these two quotes.",
      answer:
        "Both quotes include VAT. On base price alone, quote A is KRW 30,000 cheaper, but add the Seoul travel fee and the order flips.\n\n" +
        "Amounts below are in KRW.\n\n| Item | A | B |\n|---|---|---|\n" +
        "| Base | 300,000 | 330,000 |\n" +
        "| Seoul travel | 50,000 | Included |\n" +
        "| Revisions | 1 | 2 |\n" +
        "| 2nd revision | 30,000 | Included |",
      answerSnippet: "Both quotes include VAT",
      questionTitle: "Include travel costs in the comparison?",
      questionPrompt: "Only quote A lists a separate Seoul travel fee of KRW 50,000.",
      options: ["Include", "Exclude"],
    },
    notes: { title: "Meeting notes summary", ask: "Summarize today's meeting recording.", summary: "Pulling decisions from the recording", answer: "I'm pulling the decisions out of the recording first." },
    trip: { title: "Jeju trip plan", ask: "Plan a 4-day Jeju trip.", summary: "Sorted the 4-day plan by date", answer: "I laid out the 4-day plan day by day." },
    receipts: { title: "Receipt sorting", ask: "Sort this month's receipts.", summary: "Split the receipts by category", answer: "I split this month's receipts by category." },
  },
};

// `--copy=<file.json>` swaps the words for another scene with the same shape ({ ko, en }, each
// with langTag, main, quote, notes, trip, receipts, and optionally cwd), for example a blog post's
// own sample conversation. Layout, checks, and file names stay the same.
const copyArg = args.find((arg) => arg.startsWith("--copy="))?.slice("--copy=".length);
if (copyArg) Object.assign(COPY, JSON.parse(readFileSync(resolve(copyArg), "utf8")));

/** Words that must not appear anywhere in the visible text of this scene. */
const FORBIDDEN = /deploy|staging|release|webhook|pipeline|배포|스테이징|릴리즈|릴리스|웹훅|파이프라인/i;

/* ------------------------------------------------------ fixture module */

/**
 * The replacement for web/phone/src/demo/fixtures.ts. Same exports, same shapes, plain
 * data. Timestamps are relative to the moment the page loads, so list times read as
 * "2분 전" / "2m ago" whenever this is run (the original pins a clock in 2026-10).
 */
function fixtureModule(locale, questionMode) {
  const c = COPY[locale];
  return `// Generated by tools/product-content/pwa/capture.mjs (locale ${locale}, question ${questionMode}). Illustrative sample data.
export const DEMO_NOW = new Date();
const at = (minutesAgo) => new Date(DEMO_NOW.getTime() - minutesAgo * 60000 - 20000).toISOString();
const C = ${JSON.stringify(c)};
const CWD = C.cwd ?? "/Users/you/Pickles/photo-quotes";
const QUESTION_MODE = ${JSON.stringify(questionMode)};

function message(partial) { return { createdAt: at(30), ...partial }; }

function session(partial) {
  return {
    cwd: CWD,
    createdAt: at(90),
    updatedAt: at(5),
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
    revision: 1,
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...partial,
  };
}

const quoteRequest = QUESTION_MODE === "confirm"
  ? { id: "q-quote-travel", sessionId: "s-deploy", method: "confirm", title: C.quote.questionTitle, prompt: C.quote.questionPrompt, createdAt: at(2) }
  : { id: "q-quote-travel", sessionId: "s-deploy", method: "select", title: C.quote.questionTitle, prompt: C.quote.questionPrompt, options: C.quote.options, createdAt: at(2) };

const quoteSession = session({
  id: "s-deploy",
  title: C.quote.title,
  status: "waiting_for_input",
  updatedAt: at(2),
  lastSummary: C.quote.questionTitle,
  activitySummary: { read: 2, bash: 0, edit: 0, write: 0, thinking: 3, other: 0 },
  pendingExtensionUiRequest: quoteRequest,
  messages: [
    message({ id: "u1", kind: "user_text", text: C.quote.ask, createdAt: at(6), originatedBy: "user" }),
    message({ id: "a1", kind: "agent_text", text: C.quote.answer, createdAt: at(3) }),
    message({ id: "q1", kind: "agent_question", createdAt: at(2), question: { id: "q-quote-travel", sessionId: "s-deploy", method: QUESTION_MODE, title: C.quote.questionTitle, createdAt: at(2) } }),
  ],
});

const notesSession = session({
  id: "s-notes",
  title: C.notes.title,
  status: "running",
  updatedAt: at(5),
  lastSummary: C.notes.summary,
  activitySummary: { read: 3, bash: 0, edit: 0, write: 0, thinking: 4, other: 0 },
  messages: [
    message({ id: "n1", kind: "user_text", text: C.notes.ask, createdAt: at(9), originatedBy: "user" }),
    message({ id: "n2", kind: "agent_text", text: C.notes.answer, createdAt: at(5) }),
  ],
});

const tripSession = session({
  id: "s-trip",
  title: C.trip.title,
  status: "completed",
  updatedAt: at(48),
  lastSummary: C.trip.summary,
  finalAnswer: C.trip.answer,
  messages: [
    message({ id: "t1", kind: "user_text", text: C.trip.ask, createdAt: at(60), originatedBy: "user" }),
    message({ id: "t2", kind: "agent_text", text: C.trip.answer, createdAt: at(48) }),
  ],
});

const receiptsSession = session({
  id: "s-receipts",
  title: C.receipts.title,
  status: "completed",
  updatedAt: at(150),
  lastSummary: C.receipts.summary,
  finalAnswer: C.receipts.answer,
  messages: [
    message({ id: "r1", kind: "user_text", text: C.receipts.ask, createdAt: at(170), originatedBy: "user" }),
    message({ id: "r2", kind: "agent_text", text: C.receipts.answer, createdAt: at(150) }),
  ],
});

export const demoSessions = [quoteSession, notesSession, tripSession, receiptsSession];

export const demoGroups = [];

export const demoFolders = { pinned: [CWD], recent: [] };

export const demoMac = { connected: true, name: "MacBook Pro", appVersion: "0.9.3-beta.2", dictation: { available: true } };

export const demoMain = {
  busy: false,
  tasks: [],
  decisions: [],
  messages: [
    { id: "mm1", role: "user", text: C.main.user, createdAt: at(2) },
    { id: "mm2", role: "assistant", text: C.main.assistant, createdAt: at(1) },
  ],
};

export function demoRooms() {
  const rooms = [
    {
      id: "main",
      kind: "main",
      title: "Picky",
      status: "idle",
      preview: C.main.preview,
      updatedAt: at(1),
      unread: false,
      pinned: true,
      archived: false,
      groupIds: [],
      pendingQuestion: false,
      backgroundTasks: 0,
    },
  ];
  for (const held of demoSessions) {
    rooms.push({
      id: held.id,
      kind: "pickle",
      title: held.title,
      status: held.status,
      preview: held.lastSummary,
      updatedAt: held.updatedAt,
      unread: held.id === "s-deploy",
      pinned: false,
      archived: false,
      groupIds: [],
      cwd: held.cwd,
      pendingQuestion: held.pendingExtensionUiRequest !== undefined,
      backgroundTasks: 0,
    });
  }
  return rooms;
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
    throw new Error(`build.mjs changed: "${label}" must match exactly once. Update the anchors in tools/product-content/pwa/capture.mjs.`);
  }
  return source.slice(0, first) + replacement + source.slice(first + needle.length);
}

function buildLocale(locale, workDir) {
  const dir = join(workDir, locale);
  mkdirSync(dir, { recursive: true });
  const fixtureSource = fixtureModule(locale, questionArg);
  const fixturePath = join(dir, "fixtures.generated.js");
  writeFileSync(fixturePath, fixtureSource);
  mkdirSync(join(outRoot, "fixtures"), { recursive: true });
  writeFileSync(join(outRoot, "fixtures", `${locale}.fixtures.js`), fixtureSource);

  let script = readFileSync(join(webDir, "build.mjs"), "utf8");
  script = script.replace(/^#!.*\n/, "");
  script = replaceOnce(script, 'import { build, context } from "esbuild";', `import { build, context } from ${JSON.stringify(esbuildEntry)};`, "esbuild import");
  script = replaceOnce(script, "const webDir = dirname(fileURLToPath(import.meta.url));", `const webDir = ${JSON.stringify(webDir)};`, "webDir");
  script = replaceOnce(script, 'const generatedDir = join(webDir, ".generated");', `const generatedDir = ${JSON.stringify(join(dir, "generated"))};`, "generatedDir");
  // The quotes folder is not a repository. The gateway answers that with this document (the code alone, no message), and the room then shows the folder name alone.
  const answersPath = join(webDir, "src/demo/demo-answers.ts");
  const answers = readFileSync(answersPath, "utf8");
  const gitAnswer = answers.match(/case "session\.gitSummary":\s*return \{[\s\S]*?\n      \};/g) ?? [];
  if (gitAnswer.length !== 1 || !gitAnswer[0].includes('kind: "summary"')) {
    throw new Error("demo-answers.ts changed: the session.gitSummary answer must match exactly once. Update tools/product-content/pwa/capture.mjs.");
  }
  const answersSource = answers.replace(gitAnswer[0], 'case "session.gitSummary":\n      return { kind: "summary", error: { code: "notGitRepository" } };');
  const demoDir = JSON.stringify(join(webDir, "src/demo"));
  const plugin = `{ name: "picky-demo-fixtures-data-override", setup(b) { b.onLoad({ filter: /[\\\\/]src[\\\\/]demo[\\\\/]fixtures\\.ts$/ }, () => ({ contents: ${JSON.stringify(fixtureSource)}, loader: "js", resolveDir: ${demoDir} })); b.onLoad({ filter: /[\\\\/]src[\\\\/]demo[\\\\/]demo-answers\\.ts$/ }, () => ({ contents: ${JSON.stringify(answersSource)}, loader: "ts", resolveDir: ${demoDir} })); } }`;
  script = replaceOnce(script, "plugins: [seamPlugin(), ...plugins],", `plugins: [seamPlugin(), ${plugin}, ...plugins],`, "app plugins");

  const tempScript = join(dir, "build-demo.mjs");
  writeFileSync(tempScript, script);
  const out = join(dir, "web");
  rmSync(out, { recursive: true, force: true });
  const log = execFileSync(process.execPath, [tempScript, "--demo", "--out", out], { cwd: repoRoot, encoding: "utf8", timeout: 120_000 });
  process.stdout.write(`[${locale}] ${log}`);

  // Proof that the original fixtures are not in the bundle and the replacement is.
  const assets = join(out, "assets");
  const bundle = readdirSync(assets).filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(assets, file), "utf8")).join("\n");
  if (bundle.includes("PAYMENTS_WEBHOOK_2026Q4")) throw new Error(`[${locale}] original demo fixtures are still bundled; the data override did not apply`);
  if (!bundle.includes("q-quote-travel")) throw new Error(`[${locale}] replacement fixtures are not in the bundle`);
  if (bundle.includes("feat/remote-git-summary")) throw new Error(`[${locale}] the demo's git summary is still bundled; the answer override did not apply`);
  return out;
}

/* ------------------------------------------------------- capture step */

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
process.on("exit", () => {
  // Synchronous last resort: kill whatever Chrome is still around.
  for (const pid of livePids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});
async function cleanupAll() {
  if (cleaning) return;
  cleaning = true;
  await cleanupFrom(0);
}
const livePids = new Set();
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

async function captureLocale(locale, siteDir, outDir) {
  // Chrome, its profile and the server of one locale are gone before the next one starts.
  const mark = cleanups.length;
  try {
    return await captureLocaleInner(locale, siteDir, outDir);
  } finally {
    await cleanupFrom(mark);
  }
}

async function captureLocaleInner(locale, siteDir, outDir) {
  const lang = COPY[locale].langTag;
  const c = COPY[locale];
  const server = await startServer(siteDir);
  cleanups.push(() => new Promise((done) => server.close(() => done())));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profile = mkdtempSync(join(tmpdir(), "picky-pwa-after-chrome-"));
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

  mkdirSync(outDir, { recursive: true });
  const results = [];
  for (const shot of SHOTS) {
    await send("Page.navigate", { url: `${origin}${shot.path}` });
    await waitFor("Boolean(document.querySelector('#app')?.children.length)", `PWA render at ${shot.path}`);
    await waitFor(shot.ready, `${shot.name} content`);
    await evaluate("document.fonts ? document.fonts.ready.then(() => true) : true");
    await sleep(1200);

    const page = await evaluate(`(() => ({
      language: navigator.language,
      htmlLang: document.documentElement.lang,
      dark: matchMedia("(prefers-color-scheme: dark)").matches,
      text: document.body.innerText,
      tablesFit: [...document.querySelectorAll('table')].every(table => table.scrollWidth <= table.parentElement.clientWidth + 1),
      attrs: [...document.querySelectorAll("[placeholder],[aria-label],[title],[alt]")]
        .flatMap((el) => ["placeholder", "aria-label", "title", "alt"].map((name) => el.getAttribute(name)).filter(Boolean)),
    }))()`);
    const visible = `${page.text}\n${page.attrs.join("\n")}`;
    const normalized = page.text.replace(/\s+/g, " ").toLowerCase();
    const required =
      shot.name === "pwa-rooms-dark.png"
        ? [c.quote.title, c.notes.title, c.trip.title, c.receipts.title]
        : [c.quote.title, c.quote.ask, c.quote.answerSnippet, c.quote.questionTitle, c.quote.questionPrompt];
    const checks = {
      languageMatches: page.language.toLowerCase().startsWith(locale),
      htmlLangMatches: page.htmlLang === locale,
      dark: page.dark,
      tablesFit: page.tablesFit,
      requiredTextPresent: required.every((text) => normalized.includes(text.replace(/\s+/g, " ").toLowerCase())),
      missingText: required.filter((text) => !normalized.includes(text.replace(/\s+/g, " ").toLowerCase())),
      forbiddenWords: [...new Set(visible.match(new RegExp(FORBIDDEN.source, "gi")) ?? [])],
      stray: locale === "en" ? [...new Set(visible.match(/[\uAC00-\uD7A3]+/g) ?? [])] : [],
    };
    checks.pass =
      checks.languageMatches && checks.htmlLangMatches && checks.dark && checks.tablesFit && checks.requiredTextPresent && checks.forbiddenWords.length === 0 && checks.stray.length === 0;

    const png = Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const expected = [VIEWPORT.width * VIEWPORT.deviceScaleFactor, VIEWPORT.height * VIEWPORT.deviceScaleFactor];
    checks.dimensionsMatch = width === expected[0] && height === expected[1];
    checks.pass = checks.pass && checks.dimensionsMatch;
    const file = join(outDir, shot.name);
    writeFileSync(file, png);
    results.push({
      file: file.replace(`${outRoot}/`, ""),
      route: shot.path,
      pixels: `${width}x${height}`,
      bytes: png.length,
      sha256: createHash("sha256").update(png).digest("hex"),
      language: page.language,
      checks,
    });
    console.log(`[${locale}] ${checks.pass ? "ok  " : "FAIL"} ${file} ${width}x${height}`);
    if (!checks.pass) console.error(JSON.stringify(checks));
  }
  return { chrome: version.Browser, userAgent: version["User-Agent"], blockedExternalRequests: blocked, shots: results };
}

/* ---------------------------------------------------------------- main */

let failed = false;
const workDir = join(outRoot, ".work");
try {
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  if (!keepWork) cleanups.push(() => rmSync(workDir, { recursive: true, force: true }));

  const siteDirs = {};
  for (const locale of ["ko", "en"]) siteDirs[locale] = buildLocale(locale, workDir);

  const captured = {};
  for (const locale of ["ko", "en"]) {
    captured[locale] = await captureLocale(locale, siteDirs[locale], join(outRoot, locale));
    if (captured[locale].shots.some((shot) => !shot.checks.pass)) failed = true;
    if (captured[locale].blockedExternalRequests.length > 0) console.warn(`[${locale}] blocked external requests:`, captured[locale].blockedExternalRequests);
  }

  let head = "unknown";
  try {
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    /* not fatal */
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    repoHead: head,
    script: "tools/product-content/pwa/capture.mjs",
    scenario: copyArg ? `copy override: ${copyArg}` : "quote-comparison",
    questionMode: questionArg,
    viewport: { cssPixels: `${VIEWPORT.width}x${VIEWPORT.height}`, deviceScaleFactor: VIEWPORT.deviceScaleFactor, colorScheme: "dark" },
    method: {
      app: "production web/phone sources built with `--demo`, served from an isolated output directory",
      replaced: "web/phone/src/demo/fixtures.ts at build time through an esbuild onLoad data override (plain data, same exports), and the session.gitSummary answer in src/demo/demo-answers.ts, which becomes the Host's not-a-git-repository error because the quotes folder is no repository",
      notReplaced: "components, CSS, layout, labels, i18n catalog, demo transport. No DOM edits after render, no drawn UI, nothing hidden.",
      fixtureSources: ["fixtures/ko.fixtures.js", "fixtures/en.fixtures.js"],
      timestamps: "relative to page load, so list times read like '2분 전' / '2m ago'",
      isolation: "127.0.0.1 random-port server, throwaway Chrome profile in os.tmpdir(), non-local requests failed via CDP Fetch",
    },
    claims: {
      sample: "Illustrative sample. Not a recording of a real completed agent task; the amounts and the conversation are fixture data.",
      conditions: [
        "Phone access is optional and off by default; the phone is paired from the Mac app.",
        "It runs only over a network path the user sets up themselves (their own Tailscale tailnet or Cloudflare Tunnel).",
        "The Mac must be awake with Picky running.",
      ],
    },
    locales: captured,
    allChecksPassed: !failed,
  };
  writeFileSync(join(outRoot, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`manifest: ${join(outRoot, "manifest.json")}`);
  console.log(failed ? "RESULT: checks failed, see manifest.json" : "RESULT: all checks passed");
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  clearTimeout(hardTimer);
  await cleanupAll();
}
process.exit(failed ? 1 : 0);
