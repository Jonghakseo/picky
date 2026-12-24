#!/usr/bin/env node
// Writes icons.html and icons.png, a contact sheet of every mapped icon, for comparing with the Mac by eye.
// Usage: node web/ui/tools/icon/contact-sheet.mjs <output folder>   (needs Chrome, see docs/build-and-test.md)

import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openCheckTab } from "../../../phone/tools/check-chrome.mjs";
import { repoRoot } from "./scan-symbols.mjs";

const CSS = `
body { margin: 0; padding: 24px; background: #fff; color: #1b1b1f; font: 12px "Segoe UI", system-ui, sans-serif; width: 1400px; box-sizing: border-box; }
h1 { font-size: 20px; margin: 0; } h2 { font-size: 15px; margin: 24px 0 8px; }
.grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.card { border: 1px solid #ddd; border-radius: 6px; padding: 8px; overflow-wrap: anywhere; }
.card small { color: #666; } .card p { margin: 4px 0 0; color: #444; font-size: 11px; }
.sizes { display: flex; gap: 6px; margin: 6px 0; }
.sizes > span { display: flex; flex: 1; gap: 10px; align-items: center; justify-content: center; height: 32px; border-radius: 4px; overflow: hidden; }
.sizes > span > span { display: flex; }
.light { background: #f5f5f7; color: #1b1b1f; } .dark { background: #1e1e22; color: #ececf0; }`;

const out = process.argv[2];
if (!out) {
  console.error("Usage: node web/ui/tools/icon/contact-sheet.mjs <output folder>");
  process.exit(64);
}
const { build } = createRequire(path.join(repoRoot, "web/phone/package.json"))("esbuild");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("contact-sheet.tsx", import.meta.url))],
  bundle: true, write: false, minify: true, format: "iife", target: "es2022", jsx: "automatic", jsxImportSource: "preact",
});
const script = bundle.outputFiles[0].text.replaceAll("</script", "<\\/script");
mkdirSync(out, { recursive: true });
const html = path.resolve(out, "icons.html");
writeFileSync(html, `<!doctype html><meta charset="utf-8"><title>Picky icons</title><style>${CSS}</style><body><script>${script}</script>\n`);

const tab = await openCheckTab();
try {
  await tab.send("Page.enable");
  await tab.send("Page.navigate", { url: pathToFileURL(html).href });
  let height = 0;
  for (let i = 0; i < 100 && !height; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    height = await tab.evaluate(`document.querySelectorAll(".card").length > 0 && Promise.all([...document.images].map((image) => image.decode())).then(() => document.documentElement.scrollHeight)`);
  }
  if (!height) throw new Error("The contact sheet drew nothing");
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 1400, height, deviceScaleFactor: 2, mobile: false });
  const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path.join(out, "icons.png"), Buffer.from(data, "base64"));
} finally {
  await tab.close();
}
console.log(`Wrote ${html} and icons.png`);
