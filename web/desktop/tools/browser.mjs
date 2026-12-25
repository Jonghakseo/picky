/** Headless Chrome for the desktop pages' checks: the phone's harness, a built page folder, and steps a user would take. */
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { buildDesktop } from "../build.mjs";
import { openCheckTab } from "../../phone/tools/check-chrome.mjs";

export { openCheckTab };

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };

/** The dev build, which keeps the recorded states, on a loopback port. */
export async function serveRecordings() {
  const outDir = mkdtempSync(join(tmpdir(), "picky-desktop-page-"));
  await buildDesktop({ outDir, dev: true });
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://x").pathname).replace(/^[/\\]+/, "") || "index.html";
    try {
      response.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" }).end(readFileSync(join(outDir, path)));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(outDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}

/** A tab with what the checks repeat: size, navigation, the pointer, keys, waiting. */
export function driver(tab) {
  const { send, evaluate } = tab;
  const page = {
    ...tab,
    size: (width, height, scale = 1) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }),
    /** Pages see themselves focused, as the only window a user works in would. */
    async open(url) {
      await send("Page.enable");
      await send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await send("Page.navigate", { url });
      await page.until("the page drew something", "document.readyState === 'complete' && (document.querySelector('.hud[data-ready], .hud-connection, [data-reference], .dock-minimized, #hub[data-ready], #document:is([data-ready], [data-waiting])') !== null)");
      await evaluate("document.fonts.ready.then(() => true)");
    },
    async until(what, expression, ms = 15_000) {
      const end = Date.now() + ms;
      for (;;) {
        if (await evaluate(`Boolean(${expression})`)) return;
        if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
    box: (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return null; const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; })()`),
    /** Of the part a user can point at: the dock cuts its rows at the shell. */
    async centre(selector) {
      const box = await evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (!node) return null;
        const [own, clip] = [node.getBoundingClientRect(), (node.closest(".dock-clip") ?? document.documentElement).getBoundingClientRect()];
        const [x, y] = [Math.max(own.left, clip.left), Math.max(own.top, clip.top)];
        return { x, y, width: Math.min(own.right, clip.right) - x, height: Math.min(own.bottom, clip.bottom) - y };
      })()`);
      if (!box) throw new Error(`nothing matches ${selector}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
    mouse: (type, { x, y }, more = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? (more.buttons ? "left" : "none") : "left", clickCount: type === "mouseMoved" ? 0 : 1, ...more }),
    move: (at) => page.mouse("mouseMoved", at),
    async click(target, more = {}) {
      const at = typeof target === "string" ? await page.centre(target) : target;
      await page.move(at);
      await page.mouse("mousePressed", at, more);
      await page.mouse("mouseReleased", at, more);
    },
    /** Presses at `from` and moves there in steps; the caller releases with `mouse("mouseReleased", to)`. */
    async drag(from, to, steps = 8) {
      await page.move(from);
      await page.mouse("mousePressed", from);
      for (let step = 1; step <= steps; step += 1) {
        await page.mouse("mouseMoved", { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }, { buttons: 1 });
      }
    },
    async key(key, { code = key, modifiers = 0, text, keyCode } = {}) {
      const event = { key, code, modifiers, ...(keyCode ? { windowsVirtualKeyCode: keyCode } : {}) };
      await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    },
    type: (text) => send("Input.insertText", { text }),
    async screenshot() {
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      return Buffer.from(data, "base64");
    },
  };
  return page;
}
