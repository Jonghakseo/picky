/** The harness page in headless Chrome, for the checks beside this file. */
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { openCheckTab } from "../../../phone/tools/check-chrome.mjs";
import { buildHarness } from "./build.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".woff2": "font/woff2" };

/** Serves what `build` writes into a folder of its own; the review window's page unless told otherwise. */
export async function serveHarness(port = 0, build = buildHarness) {
  const outDir = mkdtempSync(join(tmpdir(), "picky-harness-"));
  await build(outDir);
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://x").pathname).replace(/^[/\\]+/, "") || "index.html";
    try {
      const body = readFileSync(join(outDir, path));
      response.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(outDir, { recursive: true, force: true });
    },
  };
}

export async function openHarness(origin) {
  const tab = await openCheckTab();
  const { send, evaluate } = tab;
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin });
  const page = {
    ...tab,
    size: (width, height, scale = 1) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }),
    async open(query) {
      await send("Page.navigate", { url: "about:blank" });
      await send("Page.navigate", { url: `${origin}/?${new URLSearchParams(query)}` });
      // While the new document is being made there is no root element yet, and reading from it would throw instead of waiting.
      await page.until("the scene is drawn", "document.documentElement?.dataset.ready === 'yes'");
    },
    async until(what, expression, ms = 20_000) {
      const end = Date.now() + ms;
      while (!(await evaluate(`Boolean(${expression})`))) {
        if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    /** Fills `events` with a trace's events until the trace is complete. */
    traced: (events) => new Promise((resolve) => {
      const stop = tab.listen((method, params) => {
        if (method === "Tracing.dataCollected") for (const event of params.value) events.push(event);
        if (method !== "Tracing.tracingComplete") return;
        stop();
        resolve();
      });
    }),
    /** Two frames: a state change has been drawn. */
    settle: () => evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))"),
    box: (selector, index = 0) => evaluate(`(() => { const node = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!node) return null; const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; })()`),
    async centre(selector, index = 0) {
      const box = await page.box(selector, index);
      if (!box) throw new Error(`nothing matches ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
    mouse: (type, at, more = {}) => send("Input.dispatchMouseEvent", { type, ...at, button: type === "mouseMoved" && !more.buttons ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1, ...more }),
    async click(target, { index = 0, count = 1, ...more } = {}) {
      const at = typeof target === "string" ? await page.centre(target, index) : target;
      await page.mouse("mouseMoved", at);
      for (let click = 1; click <= count; click += 1) {
        await page.mouse("mousePressed", at, { clickCount: click, ...more });
        await page.mouse("mouseReleased", at, { clickCount: click, ...more });
      }
      await page.settle();
    },
    async drag(from, to, { steps = 6, release = true } = {}) {
      await page.mouse("mouseMoved", from);
      await page.mouse("mousePressed", from);
      for (let step = 1; step <= steps; step += 1) await page.mouse("mouseMoved", { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }, { buttons: 1 });
      await page.settle();
      if (release) await page.mouse("mouseReleased", to);
      await page.settle();
    },
    wheel: (at, deltaX, deltaY) => send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX, deltaY }),
    /** `modifiers`: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift. `commands` run what the browser binds to the chord, such as copy. */
    async key(key, { modifiers = 0, text, code = key, keyCode = { Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40 }[key] ?? key.toUpperCase().charCodeAt(0), commands } = {}) {
      const event = { key, code, modifiers, windowsVirtualKeyCode: keyCode };
      await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      await page.settle();
    },
    async type(text) {
      await send("Input.insertText", { text });
      await page.settle();
    },
    /** What Ctrl+C puts on the clipboard. */
    async copy() {
      await evaluate("navigator.clipboard.writeText('(nothing copied)')");
      await page.key("c", { modifiers: 4, commands: ["copy"] });
      return evaluate("navigator.clipboard.readText()");
    },
    screenshot: async () => Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })).data, "base64"),
  };
  return page;
}
