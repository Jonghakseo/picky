// Runs the packaged shell on a real Windows desktop with real input and says what happened. Started on the signed-in desktop by run.sh:
//   node check.mjs <app folder> <out folder> [steps]
// It uses a support folder of its own and the mock runtime. Results go to result.json, screenshots beside it.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const [app, out, only = ""] = process.argv.slice(2);
process.env.PICKY_CHECK_KOFFI = join(app, "resources/app/node_modules/koffi/src/koffi/index.cjs");
const w = await import("./win32.mjs");
const { sleep } = w;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const support = join(out, "support");
const project = join(out, "내 프로젝트");
mkdirSync(project, { recursive: true });
const result = { started: new Date().toISOString(), steps: {} };
const note = (line) => { appendFileSync(join(out, "check.log"), `${new Date().toISOString()} ${line}\n`); console.log(line); };
const save = () => writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
const freePort = () => new Promise((resolve) => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
async function until(what, test, ms = 20_000) {
  for (const end = Date.now() + ms; ;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
    await sleep(50);
  }
}
async function step(name, run) {
  if (only !== "" && !only.split(",").includes(name) && !["start", "peer"].includes(name)) return;
  const began = Date.now();
  try {
    const facts = await run();
    result.steps[name] = { ok: facts?.ok !== false, ms: Date.now() - began, ...facts };
  } catch (error) {
    result.steps[name] = { ok: false, ms: Date.now() - began, error: String(error.stack ?? error) };
    try { w.screenshot(join(out, `${name}-failed.png`)); } catch { /* the reason is above */ }
  }
  note(`${result.steps[name].ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(result.steps[name]).slice(0, 1500)}`);
  save();
}

/* Processes ------------------------------------------------------------------------------------------------------------------ */

const powershell = (script) => execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
/** Everything that runs from the app's folder. */
function processes() {
  const all = JSON.parse(powershell("ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath)") || "[]");
  return all.filter(({ ExecutablePath, CommandLine }) => (ExecutablePath ?? "").toLowerCase().startsWith(app.toLowerCase()) && !(CommandLine ?? "").includes("check.mjs"))
    .map(({ ProcessId, ParentProcessId, Name, CommandLine }) => ({ pid: ProcessId, parent: ParentProcessId, name: Name, role: roleOf(CommandLine ?? "") }));
}
function roleOf(line) {
  if (/client-core[\\/]main\.mjs/.test(line)) return "client-core";
  if (/dist[\\/]host[\\/]index\.js/.test(line)) return "host";
  if (/agentd[\\/]dist[\\/]index\.js/.test(line)) return "daemon";
  const type = /--type=([\w-]+)/.exec(line)?.[1];
  if (type) return type;
  return /Picky\.exe/i.test(line) ? "shell" : line.slice(0, 160);
}
const shells = () => processes().filter(({ role }) => role === "shell");
async function noneLeft(ms) {
  const began = Date.now();
  let left = processes();
  while (left.length > 0 && Date.now() - began < ms) { await sleep(500); left = processes(); }
  return { ok: left.length === 0, left, afterMs: Date.now() - began };
}

/* The pages, over Chromium's debugging port ---------------------------------------------------------------------------------- */

const debugPort = await freePort();
class Tab {
  static async open(match, ms = 60_000) {
    const target = await until(`a page ${match} is there`, async () => {
      try { return (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find((entry) => entry.type === "page" && match.test(entry.url)); } catch { return undefined; }
    }, ms);
    const tab = new Tab();
    tab.socket = new WebSocket(target.webSocketDebuggerUrl);
    tab.waiting = new Map();
    tab.next = 0;
    tab.socket.addEventListener("message", ({ data }) => { const message = JSON.parse(data); tab.waiting.get(message.id)?.(message); tab.waiting.delete(message.id); });
    await new Promise((resolve, reject) => { tab.socket.addEventListener("open", resolve); tab.socket.addEventListener("error", reject); });
    return tab;
  }
  send(method, params = {}, ms = 15_000) {
    const id = (this.next += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} got no answer`)), ms);
      this.waiting.set(id, (message) => { clearTimeout(timer); if (message.error) reject(new Error(message.error.message)); else resolve(message.result); });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async read(expression) {
    const { result: value, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, 90_000);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return value.value;
  }
  until(what, expression, ms) { return until(what, () => this.read(`(() => { try { return ${expression}; } catch { return false; } })()`), ms); }
  /** The middle of an element, on the screen. */
  async at(selector) {
    await this.until(`${selector} is there`, `document.querySelector(${JSON.stringify(selector)}) !== null`);
    const { x, y, scale } = await this.read(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, scale: devicePixelRatio }; })()`);
    const { rect } = this.window();
    return [Math.round(rect.x + x * scale), Math.round(rect.y + y * scale)];
  }
  async click(selector) {
    await w.moveTo(...(await this.at(selector)));
    await sleep(250);
    // It may have moved: the dock opens under the pointer.
    const at = await this.at(selector);
    w.moveTo(...at);
    await sleep(80);
    w.buttonDown();
    await sleep(40);
    w.buttonUp();
    await sleep(120);
    return at;
  }
  /** The dock shows its buttons and names only under the pointer. */
  async openDock() {
    w.moveTo(...(await this.at(".dock-shell, .dock-minimized")));
    await this.until("the dock is open", "document.querySelector('.dock.is-expanded')", 5_000);
    await sleep(400);
  }
  async clickDock(selector) {
    await this.openDock();
    return this.click(selector);
  }
  close() { this.socket.close(); }
}
const mainPid = () => shells()[0]?.pid;
let pid;
const picky = () => w.windows().filter((window) => window.pid === pid && window.visible);
const hudWindow = () => picky().find(({ ex, class: name }) => ex.includes("TOPMOST") && name !== "#32770");
const hubWindow = () => picky().find(({ ex, title }) => !ex.includes("TOPMOST") && title !== "" );
async function hudTab() { const tab = await Tab.open(/127\.0\.0\.1:\d+\/$/); tab.window = () => hudWindow(); return tab; }
async function hubTab() { const tab = await Tab.open(/\/hub\.html/); tab.window = () => { const hub = hubWindow(); const frame = clientOrigin(hub); return { rect: frame }; }; return tab; }
/** Where the page of a framed window begins: its inner window. */
function clientOrigin(hub) {
  let child = w.fn.GetWindow(hub.handle, 5);
  while (child) { const window = w.describe(child); if (window.class === "Chrome_RenderWidgetHostHWND") return window.rect; child = w.fn.GetWindow(child, 2); }
  return hub.rect;
}

const environment = { ...process.env, PICKY_APP_SUPPORT_DIR: support, PICKY_AGENTD_RUNTIME: "mock", PICKY_SKIP_ONBOARDING: "1", PICKY_AGENTD_PORT: String(await freePort()), PI_CODING_AGENT_DIR: join(out, "pi-agent"), PICKY_DEFAULT_CWD: project, PICKY_MAIN_AGENT_CWD: project };
delete environment.PICKY_CHECK_KOFFI;
function start(...args) {
  const child = spawn(join(app, "Picky.exe"), [`--remote-debugging-port=${debugPort}`, ...args], { env: environment, stdio: "ignore", detached: true });
  child.unref();
  return child.pid;
}
/** One command to client-core, with the page's own sign-in. */
const command = (tab, name, args) => tab.read(`new Promise((resolve, reject) => {
  const socket = new WebSocket("ws://" + location.host + "/pages");
  setTimeout(() => reject(new Error("no answer")), 60000);
  socket.onopen = () => { socket.send(JSON.stringify({ type: "signIn", key: sessionStorage.getItem("picky-page-key") })); socket.send(JSON.stringify({ type: "command", id: "x", name: ${JSON.stringify(name)}, args: ${JSON.stringify(args)} })); };
  socket.onmessage = ({ data }) => { const message = JSON.parse(data); if (message.type === "result") { socket.close(); resolve(message.outcome); } };
})`);
const peerState = () => { try { return JSON.parse(readFileSync(join(out, "peer.json"), "utf8")); } catch { return { clicks: 0, text: "", handle: 0 }; } };

/* The steps ------------------------------------------------------------------------------------------------------------------ */

let hud;
let peer;
await step("peer", async () => {
  peer = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", join(import.meta.dirname, "peer.ps1"), "-Out", join(out, "peer.json")], { stdio: "ignore" });
  const { handle } = await until("the other app is open", () => peerState().handle !== 0 && peerState(), 40_000);
  const { rect } = w.describe(handle);
  w.moveTo(rect.x + 300, rect.y + 200);
  w.buttonDown(); w.buttonUp();
  await sleep(300);
  await w.press(0x1e);
  return { ok: w.foreground()?.handle === handle, foreground: w.foreground() };
});

await step("start", async () => {
  const began = Date.now();
  pid = start();
  hud = await hudTab();
  const pageMs = Date.now() - began;
  await hud.until("the dock is ready", "document.querySelector('.hud[data-ready]')", 120_000);
  const readyMs = Date.now() - began;
  await sleep(1500);
  w.screenshot(join(out, "1-dock.png"));
  const tree = processes();
  const window = hudWindow();
  const roles = tree.map(({ role }) => role);
  return {
    ok: ["shell", "client-core", "host", "daemon"].every((role) => roles.includes(role)) && w.foreground()?.handle === peerState().handle && window.ex.includes("NOACTIVATE") && !window.ex.includes("APPWINDOW"),
    pageMs, readyMs, tree, window, foregroundStaysPeer: w.foreground()?.handle === peerState().handle,
    page: await hud.read("({ size: [innerWidth, innerHeight], scale: devicePixelRatio, lang: document.documentElement.lang, class: document.documentElement.className, bridge: typeof window.pickyHud, node: typeof require + typeof process, shapes: [...document.querySelectorAll('[data-chrome]')].map((node) => { const r = node.getBoundingClientRect(); return [node.className, r.x, r.y, r.width, r.height]; }) })"),
  };
});

let created;
await step("create", async () => {
  const pinned = await command(hud, "folders.pin", { cwd: project });
  await until("the Host takes a change", async () => (await command(hud, "folders.pin", { cwd: project })).ok, 60_000);
  await hud.clickDock(".dock-utilities .is-new");
  await hud.until("the popover lists the folder", "document.querySelector('.hud-folder-start')");
  await sleep(400);
  w.screenshot(join(out, "2-new.png"));
  const folder = await hud.read("document.querySelector('.hud-folder-name').textContent");
  await hud.click(".hud-folder-start");
  created = await hud.until("the card opened", "document.querySelector('[data-card]')?.dataset.card", 90_000);
  await hud.until("the composer has the keyboard", "document.hasFocus() && document.activeElement?.matches('.composer-editor')", 10_000);
  w.screenshot(join(out, "3-card.png"));
  return { ok: w.foreground()?.handle === hudWindow().handle, pinned, folder, created, foreground: w.foreground() };
});

/** 2-set Korean keys: g k s r m f are the letters of the word for Hangul. */
const HANGUL = [0x22, 0x25, 0x1f, 0x13, 0x32, 0x21];
await step("ime", async () => {
  const typed = async () => { for (const scan of HANGUL) await w.press(scan, { wait: 60 }); await sleep(200); return hud.read("document.querySelector('.composer-editor').value"); };
  let value = await typed();
  let toggled = false;
  if (value !== "한글") {
    toggled = true;
    for (let i = 0; i < 8; i += 1) await w.press(0x0e);
    await w.press(0x38, { extended: true, wait: 300 });
    value = await typed();
  }
  w.screenshot(join(out, "4-ime.png"));
  // One Enter ends the composition and sends.
  await w.press(0x1c);
  await hud.until("the answer is there", "document.querySelector('.msgs')?.textContent.includes('Mock response to: 한글')", 30_000);
  await sleep(500);
  w.screenshot(join(out, "5-answer.png"));
  const sent = await hud.read("({ field: document.querySelector('.composer-editor').value, times: document.querySelector('.msgs').textContent.split('Mock response to:').length - 1 })");
  return { ok: value === "한글" && sent.times === 1 && sent.field === "", value, toggled, sent };
});

await step("closeCard", async () => {
  await hud.click(".hud-card-close");
  await hud.until("the card is closed", "document.querySelector('[data-card]') === null");
  await sleep(300);
  const before = peerState().text;
  await w.press(0x02);
  await sleep(300);
  return { ok: w.foreground()?.handle === peerState().handle && peerState().text !== before, foreground: w.foreground(), typedInPeer: [before, peerState().text] };
});

await step("clicks", async () => {
  // Points inside and outside of the dock, with the pointer jumping there from elsewhere just before the click.
  await hud.read("window.__downs = 0; document.addEventListener('pointerdown', () => { window.__downs += 1; }, true); true");
  const rounds = 600;
  const wrong = [];
  const { rect } = hudWindow();
  let [inside, outside] = [0, 0];
  for (let i = 0; i < rounds; i += 1) {
    const isInside = i % 2 === 0;
    w.moveTo(rect.x + Math.round(rect.width * (0.3 + Math.random() * 0.3)), rect.y + Math.round(rect.height * (0.6 + Math.random() * 0.3)));
    await sleep(isInside ? 4 : 250);
    const shape = await hud.read("(() => { const r = document.querySelector('.dock-shell').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, scale: devicePixelRatio }; })()");
    const gap = 6 + Math.random() * 8;
    // The inner edge has no button and no handle (a double click there moves the dock), and beside it is the other app.
    const [x, y] = isInside ? [shape.x + (shape.x > 200 ? 2 : shape.width - 2), shape.y + shape.height * (0.4 + Math.random() * 0.2)] : [shape.x + (shape.x > 200 ? -gap : shape.width + gap), shape.y + shape.height * Math.random()];
    const before = [await hud.read("window.__downs"), peerState().clicks];
    const at = [Math.round(rect.x + x * shape.scale), Math.round(rect.y + y * shape.scale)];
    w.moveTo(...at);
    if (i % 3 > 0) await sleep(Math.random() * 30);
    w.buttonDown(); w.buttonUp();
    // Either one tells of it in its own time.
    let after = before;
    for (const end = Date.now() + 1500; Date.now() < end && after[0] + after[1] === before[0] + before[1];) { await sleep(20); after = [await hud.read("window.__downs"), peerState().clicks]; }
    await sleep(30);
    after = [await hud.read("window.__downs"), peerState().clicks];
    const [page, other] = [after[0] - before[0], after[1] - before[1]];
    if (isInside ? page === 1 && other === 0 : page === 0 && other === 1) { if (isInside) inside += 1; else outside += 1; } else wrong.push({ i, isInside, page, other, at, shape, under: w.windowAt(...at)?.title });
    if (wrong.length > 20) break;
    const card = await hud.read("document.querySelector('[role=menu],[role=dialog],[data-card]') !== null");
    if (card) await w.press(0x01);
  }
  return { ok: wrong.length === 0, rounds, inside, outside, wrong: wrong.slice(0, 8) };
});

let hub;
await step("secondStart", async () => {
  start("picky://hub/settings");
  hub = await hubTab();
  await hub.until("the Hub is ready", "document.querySelector('#hub')?.dataset.ready === ''", 60_000);
  await sleep(1500);
  w.screenshot(join(out, "6-hub.png"));
  const window = hubWindow();
  const count = shells().length;
  return { ok: count === 1 && w.foreground()?.handle === window.handle, shells: count, window, page: await hub.read("({ title: document.title, text: document.querySelector('#hub').innerText.slice(0, 200), bridge: Object.keys(window.pickyHub ?? {}) })") };
});

await step("folderDialog", async () => {
  // As the New popover asks: from the dock, with another app in front.
  const { rect } = w.describe(peerState().handle);
  const minimized = hubWindow();
  if (minimized) { hub.read("window.pickyHub.close()"); await until("the Hub is hidden", () => !hubWindow(), 10_000); }
  w.moveTo(rect.x + 300, rect.y + 60);
  w.buttonDown(); w.buttonUp();
  await sleep(400);
  const asked = command(hud, "shell.chooseFolder", { use: "newPickle", startIn: project });
  const dialog = await until("the dialog is open", () => w.windows().find((window) => window.pid === pid && window.visible && window.class === "#32770"), 10_000);
  await sleep(1200);
  w.screenshot(join(out, "6b-folder-dialog.png"));
  const front = w.foreground();
  const again = await command(hud, "shell.chooseFolder", {});
  await w.press(0x01);
  const answer = await asked;
  await sleep(500);
  const count = w.windows().filter((window) => window.pid === pid && window.visible && window.class === "#32770").length;
  return { ok: front?.handle === dialog.handle && answer.ok && answer.value.path === null && again.value.path === null && count === 0 && w.foreground()?.handle === peerState().handle, dialog, front, again, answer, after: w.foreground() };
});

await step("hideShow", async () => {
  const display = await hud.read("window.pickyHud.display");
  const hide = await command(hud, "settings.change", { changes: [{ path: ["hudDockVisibilityByDisplayID", display], value: false }] });
  await until("the dock is hidden", () => !hudWindow(), 10_000);
  await sleep(500);
  await command(hud, "settings.change", { changes: [{ path: ["hudDockVisibilityByDisplayID", display], remove: true }] });
  await until("the dock is back", () => hudWindow(), 10_000);
  await sleep(500);
  await hud.clickDock(`[data-row="${created}"]`);
  await hud.until("a click opens the card again", "document.querySelector('[data-card]')");
  w.screenshot(join(out, "7-after-hide.png"));
  await hud.click(".hud-card-close");
  await hud.until("closed", "document.querySelector('[data-card]') === null");
  return { hide };
});

await step("resolution", async () => {
  const before = hudWindow().rect;
  const set = w.setResolution(1920, 1200);
  await sleep(4000);
  const during = { window: hudWindow()?.rect, page: await hud.read("[innerWidth, innerHeight, devicePixelRatio]") };
  w.screenshot(join(out, "8-resolution.png"));
  const restored = w.restoreMode();
  await sleep(4000);
  const after = hudWindow()?.rect;
  return { ok: set === 0 && JSON.stringify(after) === JSON.stringify(before) && during.window.width !== before.width, set, restored, before, during, after };
});

await step("gpu", async () => {
  const gpu = processes().find(({ role }) => role === "gpu-process");
  await hud.clickDock(`[data-row="${created}"]`);
  await hud.until("the card is open", "document.querySelector('[data-card]')");
  process.kill(gpu.pid, "SIGKILL");
  await sleep(4000);
  w.screenshot(join(out, "9-after-gpu.png"));
  const next = processes().find(({ role }) => role === "gpu-process");
  await hud.click(".hud-card-close");
  await hud.until("the page takes clicks", "document.querySelector('[data-card]') === null");
  return { ok: next !== undefined && next.pid !== gpu.pid, before: gpu.pid, after: next?.pid };
});

await step("coreCrash", async () => {
  await hud.clickDock(`[data-row="${created}"]`);
  await hud.until("the card is open", "document.querySelector('[data-card]')");
  const before = processes();
  process.kill(before.find(({ role }) => role === "client-core").pid, "SIGKILL");
  hud.close();
  await sleep(1500);
  hud = await until("the page is served again", async () => {
    const tab = await hudTab();
    if (await tab.read("document.querySelector('.hud[data-ready]') !== null").catch(() => false)) return tab;
    tab.close();
    return undefined;
  }, 90_000);
  const card = await hud.until("its card is back", "document.querySelector('[data-card]')?.dataset.card", 20_000).catch(() => null);
  await sleep(500);
  w.screenshot(join(out, "10-after-core-crash.png"));
  const after = processes();
  const stale = before.filter(({ role }) => ["client-core", "host", "daemon"].includes(role)).filter(({ pid: old }) => after.some(({ pid: now }) => now === old));
  await hud.click(".hud-card-close").catch(() => {});
  return { ok: card === created && stale.length === 0, card, stale, after };
});

await step("toast", async () => {
  // The question of a Pickle whose card is closed is told with a notice.
  await command(hud, "session.send", { sessionId: created, kind: "followUp", text: "[mock:ask] 계속할까요?" });
  await sleep(3000);
  w.screenshot(join(out, "11-toast.png"));
  const history = powershell("$null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]; ConvertTo-Json -Compress @(@([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('com.jonghakseo.picky')) | Where-Object { $_ } | ForEach-Object { @{ tag=$_.Tag; xml=$_.Content.GetXml() } })").trim();
  const list = JSON.parse(history || "[]");
  return { ok: list.some(({ xml }) => xml.includes(`session=${created}`)), list };
});

await step("archive", async () => {
  await hud.clickDock(`[data-row="${created}"]`);
  await hud.until("the card is open", "document.querySelector('[data-card] .hdr-archive')");
  await hud.click(".hdr-archive");
  await sleep(800);
  const question = await hud.read("document.querySelector('.hud-dialog')?.textContent ?? null");
  if (question) { w.screenshot(join(out, "12-archive-question.png")); await hud.click(".hud-dialog .is-danger, .hud-dialog .is-primary"); }
  await hud.until("it left the dock", `document.querySelector('[data-row="${created}"]') === null`, 60_000);
  await sleep(300);
  w.screenshot(join(out, "12-archived.png"));
  return { question, foreground: w.foreground()?.title };
});

const processLists = {};
await step("quit", async () => {
  processLists.beforeQuit = processes();
  if (!hub) hub = await hubTab();
  hub.close();
  hub = await hubTab();
  await hub.click("#hub-quit");
  await sleep(600);
  w.screenshot(join(out, "13-quit.png"));
  await hub.read("[...document.querySelectorAll('button')].filter((node) => node.closest('[role=dialog],[role=alertdialog],dialog')).at(-1).setAttribute('data-check-quit', '')");
  await hub.click("[data-check-quit]");
  return { before: processLists.beforeQuit.length, ...(await noneLeft(25_000)) };
});

await step("crash", async () => {
  pid = start();
  const tab = await hudTab();
  await tab.until("the dock is ready", "document.querySelector('.hud[data-ready]')", 120_000);
  await command(tab, "display.set", { display: await tab.read("window.pickyHud.display"), key: "hud", value: { position: { side: "left", anchorPercent: 40 }, preset: "large" } });
  await sleep(500);
  const before = processes();
  process.kill(pid, "SIGKILL");
  return { before: before.map(({ role }) => role), ...(await noneLeft(40_000)) };
});

await step("sessionEnd", async () => {
  // What Windows sends every window when the user signs out, without signing the desktop out.
  pid = start();
  const tab = await hudTab();
  await tab.until("the dock is ready", "document.querySelector('.hud[data-ready]')", 120_000);
  await sleep(500);
  w.screenshot(join(out, "14-restarted.png"));
  const dock = await tab.read("({ x: document.querySelector('.dock-shell').getBoundingClientRect().x, size: document.querySelector('.hud').dataset.dockSize })");
  const LOGOFF = 0x80000000;
  const answers = picky().map(({ handle, title }) => {
    const answer = Buffer.alloc(8);
    w.fn.SendMessageTimeoutW(handle, 0x11, 0, LOGOFF, 2, 5000, answer);
    w.fn.SendMessageTimeoutW(handle, 0x16, 1, LOGOFF, 2, 5000, Buffer.alloc(8));
    return { title, agrees: answer.readBigInt64LE(0).toString() };
  });
  const left = await noneLeft(25_000);
  return { answers, dock, ...left, ok: left.ok && dock.x < 100 };
});

for (const { pid: left } of processes()) try { process.kill(left, "SIGKILL"); } catch { /* gone */ }
peer?.kill();
if (existsSync(join(support, "Logs"))) cpSync(join(support, "Logs"), join(out, "logs"), { recursive: true });
result.finished = new Date().toISOString();
save();
