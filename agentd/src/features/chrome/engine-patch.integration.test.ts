import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromeEngineEnv, chromeEngineScript } from "./engine.js";

/**
 * Picky's patch of the bundled engine (patches/chrome-devtools-mcp@*.patch) against a real Chrome: a headless Chrome
 * with a temporary profile and a daemon of its own session, so the user's Chrome and Picky's daemon are never touched.
 * The tabs are read over raw DevTools sessions of the test's own, the way a page sees itself.
 */
const CHROME = process.env.PICKY_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chromeAvailable = (() => {
  try {
    accessSync(CHROME, constants.X_OK);
    return true;
  } catch {
    return false;
  }
})();

const TAB_A = "data:text/html,<title>Tab A</title>";
const TAB_B = "data:text/html,<title>Tab B</title>";
const TAB_B_WITH_FRAME = "data:text/html,<title>Tab B2</title><iframe srcdoc='<p>frame</p>'></iframe>";
const NATIVE_TABLE = "console.table.toString().includes('[native code]')";
/** Whether console.table is the browser's own in the document and in its frame. */
const TABLES = "[window, frames[0]].map((view) => view.console.table.toString().includes('[native code]'))";
const FOCUS = "JSON.stringify({ focus: document.hasFocus(), visibility: document.visibilityState })";
const FOCUSED = JSON.stringify({ focus: true, visibility: "visible" });

let chrome: ChildProcess | undefined;
let profile = "";
let port = 0;
const sessionId = `7e57-${randomBytes(4).toString("hex")}`;

function devToolsPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not report a DevTools port:\n${log}`)), 20_000);
    child.stderr?.on("data", (chunk: Buffer) => {
      log += chunk.toString("utf8");
      const match = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited before reporting a DevTools port:\n${log}`));
    });
  });
}

function engine(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [chromeEngineScript({}), ...args, "--sessionId", sessionId], {
      env: chromeEngineEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function engineOK(...args: string[]): Promise<string> {
  const run = await engine(...args);
  if (run.code !== 0) throw new Error(`engine ${args.join(" ")} failed (${run.code}):\n${run.stderr}\n${run.stdout}`);
  return run.stdout;
}

interface Target { id: string; title: string; type: string; webSocketDebuggerUrl: string }

async function tabs(): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return ((await response.json()) as Target[]).filter((target) => target.type === "page");
}

/** Evaluates `expression` in the tab titled `title` over a short session of the test's own. */
async function readTab(title: string, expression: string): Promise<unknown> {
  const target = (await tabs()).find((candidate) => candidate.title === title);
  if (!target) throw new Error(`No tab titled ${title}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await once(socket, "open");
  try {
    const answer = once(socket, "message");
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const [data] = await answer as [Buffer];
    const message = JSON.parse(data.toString("utf8")) as { result?: { result?: { value?: unknown } }; error?: unknown };
    if (message.error) throw new Error(JSON.stringify(message.error));
    return message.result?.result?.value;
  } finally {
    socket.close();
  }
}

function pageId(listOutput: string, title: string): string {
  const pages = (JSON.parse(listOutput) as { pages: { id: number; title: string }[] }).pages;
  const page = pages.find((candidate) => candidate.title === title);
  if (!page) throw new Error(`list_pages shows no ${title}:\n${listOutput}`);
  return String(page.id);
}

/** Polls until `read` returns `expected` or the deadline passes, then returns the last value read. */
async function settle(read: () => Promise<unknown>, expected: unknown, timeoutMs = 5_000): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (JSON.stringify(value) !== JSON.stringify(expected) && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    value = await read();
  }
  return value;
}

describe.skipIf(!chromeAvailable)("Picky's engine patch in a real Chrome", () => {
  beforeAll(async () => {
    profile = await mkdtemp(join(tmpdir(), "picky-engine-patch-"));
    chrome = spawn(CHROME, [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
      "--no-default-browser-check", "--disable-extensions", TAB_A,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    port = await devToolsPort(chrome);
    await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(TAB_B)}`, { method: "PUT" });
    const deadline = Date.now() + 10_000;
    while ((await tabs()).filter((tab) => tab.title.startsWith("Tab ")).length < 2 && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
  }, 30_000);

  afterAll(async () => {
    await engine("stop").catch(() => undefined);
    if (chrome && chrome.exitCode === null) {
      const exited = once(chrome, "exit");
      chrome.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, 5_000))]);
      if (chrome.exitCode === null) chrome.kill("SIGKILL");
    }
    // Chrome helpers can still write into the profile for a moment after the browser exits.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 30_000);

  it("gives back console.table when it disconnects and the real focus of the tab selected before", async () => {
    await engineOK("start", "--browserUrl", `http://127.0.0.1:${port}`, "--usageStatistics=false", "--performanceCrux=false");
    const list = await engineOK("list_pages", "--output-format", "json");
    const [a, b] = [pageId(list, "Tab A"), pageId(list, "Tab B")];
    const background = await readTab("Tab A", FOCUS);
    expect(background).toBe(JSON.stringify({ focus: false, visibility: "hidden" }));

    await engineOK("select_page", a);
    expect(await settle(() => readTab("Tab A", FOCUS), FOCUSED)).toBe(FOCUSED);
    await engineOK("select_page", b);
    expect(await settle(() => readTab("Tab A", FOCUS), background)).toBe(background);
    expect(await readTab("Tab B", FOCUS)).toBe(FOCUSED);

    // A document loaded while connected, with a frame of its own, gets the shim from the new-document script.
    await engineOK("navigate_page", b, "--type", "url", "--url", TAB_B_WITH_FRAME);
    expect(await settle(() => readTab("Tab B2", TABLES), [false, false])).toEqual([false, false]);

    await engineOK("stop");
    expect(await settle(() => readTab("Tab B2", TABLES), [true, true])).toEqual([true, true]);
    expect(await readTab("Tab A", NATIVE_TABLE)).toBe(true);
  }, 60_000);
});
