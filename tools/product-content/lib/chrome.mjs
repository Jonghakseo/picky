// Minimal headless Chrome driver over the DevTools protocol, for local fixture pages.
// It launches the installed Chrome with a throwaway profile, reuses agentd's `ws`,
// and needs no extra npm package. Chrome is stopped and the profile is deleted on
// every exit path. Set PICKY_CHROME_PATH to use a different Chrome binary.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WebSocket = createRequire(join(repoRoot, "agentd/package.json"))("ws");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function chromePath() {
  const path = process.env.PICKY_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(path)) throw new Error(`Chrome not found at ${path}; set PICKY_CHROME_PATH`);
  return path;
}

/**
 * Runs `work(page)` in a fresh headless Chrome page and always cleans up.
 * `options`: viewport {width,height}, deviceScaleFactor, colorScheme, reducedMotion, locale.
 */
export async function withPage(options, work) {
  const { viewport, deviceScaleFactor = 1, colorScheme = "light", reducedMotion = true, locale = "en-US" } = options;
  const profile = mkdtempSync(join(tmpdir(), "picky-product-content-chrome-"));
  const chrome = spawn(
    chromePath(),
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
      `--lang=${locale}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let socket;
  const stop = () => {
    try {
      socket?.close();
    } catch {
      /* already closed */
    }
    try {
      chrome.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  };
  process.once("exit", stop);
  try {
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
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json());
    socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((done, fail) => socket.once("open", done).once("error", fail));

    let nextId = 1;
    const pending = new Map();
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      const entry = message.id === undefined ? undefined : pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      message.error ? entry.fail(new Error(message.error.message)) : entry.done(message.result);
    });
    const send = (method, params = {}) =>
      new Promise((done, fail) => {
        const id = nextId++;
        pending.set(id, { done, fail });
        socket.send(JSON.stringify({ id, method, params }));
      });

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor, mobile: false });
    await send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: colorScheme },
        { name: "prefers-reduced-motion", value: reducedMotion ? "reduce" : "no-preference" },
      ],
    });

    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) {
        throw new Error(`page script failed: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ""}`);
      }
      return result.result.value;
    };
    const page = {
      evaluate,
      async goto(url, readySelector) {
        await send("Page.navigate", { url });
        const deadline = Date.now() + 20_000;
        while (!(await evaluate(`Boolean(document.querySelector(${JSON.stringify(readySelector)}))`).catch(() => false))) {
          if (Date.now() > deadline) throw new Error(`timed out waiting for ${readySelector} at ${url}`);
          await sleep(50);
        }
        await evaluate("document.fonts ? document.fonts.ready.then(() => true) : true");
      },
      async mouseMove(x, y) {
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      },
      /** getBoundingClientRect of the first match, or null. Viewport coordinates. */
      rect: (selector) =>
        evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
          const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`),
      text: (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`),
      async screenshot() {
        const { data } = await send("Page.captureScreenshot", { format: "png" });
        return Buffer.from(data, "base64");
      },
    };
    return await work(page);
  } finally {
    process.removeListener("exit", stop);
    stop();
    await sleep(200);
    rmSync(profile, { recursive: true, force: true });
  }
}
