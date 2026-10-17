#!/usr/bin/env node
// High-fidelity Google Sheets-style mockup (fixture data, no Google service, account or real Chrome profile).
//   node tools/product-content/sheets/capture.mjs
// Writes build/product-content/sheets/{ko,en}/{menu,setup,manifest}.png|json plus a root manifest.json
// (or under $PICKY_PRODUCT_CONTENT_OUT). Uses the installed Chrome through lib/chrome.mjs.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { withPage } from "../lib/chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const outRoot = join(resolve(process.env.PICKY_PRODUCT_CONTENT_OUT ?? join(repoRoot, "build/product-content")), "sheets");

const VIEWPORT = { width: 1200, height: 720 };
const EXPECTED = {
  // hand-checked sums of qty x unit price per client
  ko: { 나루상점: 1144000, 다온푸드: 653000, 모아문구: 835500, 청솔베이커리: 1308000, 하늘커피: 1395000 },
  en: { "Haneul Coffee": 1395000, "Moa Stationery": 835500, "Cheongsol Bakery": 1308000, "Daon Foods": 653000, "Naru Market": 1144000 },
};
const GRAND = 5335500;
const REFERENCES = ["https://support.google.com/docs/answer/1272900?hl=ko", "https://support.google.com/docs/answer/1272900?hl=en"];

const num = (text) => Number(text.replace(/,/g, ""));
const round = (box) => box && { x: box.x, y: box.y, width: box.width, height: box.height };
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const pngSize = (path) => {
  const bytes = readFileSync(path);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};
const union = (boxes) => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
};
const required = async (page, selector) => {
  const box = await page.rect(selector);
  assert.ok(box, `missing ${selector}`);
  return round(box);
};

const checks = [];
const note = (name) => checks.push({ name, passed: true });
const root = {};

await withPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: "light", reducedMotion: true, locale: "en-US" }, async (page) => {
  for (const lang of ["ko", "en"]) {
    const dir = join(outRoot, lang);
    mkdirSync(dir, { recursive: true });
    const open = async (state) => {
      await page.goto(`${pathToFileURL(join(here, "index.html")).href}?lang=${lang}&state=${state}`, 'html[data-ready="1"]');
      await page.mouseMove(1190, 710);
    };
    const manifest = { sourceKind: "high-fidelity mockup", lang, viewport: VIEWPORT, deviceScaleFactor: 2 };

    // ---- menu state ----
    await open("menu");
    const ledger = await page.evaluate(`[...document.querySelectorAll('.ledger tbody tr[data-row]')].map(tr =>
      [...tr.querySelectorAll('td')].slice(0, 10).map(td => td.innerText.trim()))`);
    assert.equal(ledger.length, 18, "ledger has 18 data rows");
    const sums = {};
    for (const row of ledger) {
      assert.equal(num(row[6]) * num(row[7]), num(row[8]), `sales = qty x unit for ${row[1]}`);
      sums[row[4]] = (sums[row[4]] || 0) + num(row[8]);
    }
    assert.deepEqual(sums, EXPECTED[lang], "per-client sums recomputed from the rendered ledger");
    assert.equal(Object.values(sums).reduce((a, b) => a + b, 0), GRAND);
    note(`${lang}: ledger DOM sums match hand-checked totals`);
    assert.equal(await page.text("[data-namebox]"), "A1:J19");
    assert.equal((await page.text('[data-item="pivot"]')).trim(), lang === "ko" ? "피벗 테이블" : "Pivot table");
    assert.equal((await page.text(".menubar .open")).trim(), lang === "ko" ? "삽입" : "Insert");
    const overflow = await page.evaluate(`(() => {
      const out = [];
      document.querySelectorAll('.ledger td, .ledger th, .mi .lab, .tab, .share, .title, .menubar span, .status').forEach(el => {
        if (el.scrollWidth > el.clientWidth + 1) out.push(el.className + ':' + el.innerText.slice(0, 20));
      });
      const m = document.querySelector('[data-insert-menu]').getBoundingClientRect();
      if (m.bottom > innerHeight || m.right > innerWidth) out.push('menu clipped');
      return out;
    })()`);
    assert.deepEqual(overflow, [], "no clipped text or menu");
    note(`${lang}: menu state has no clipped text`);
    const menuBounds = await required(page, '[data-item="pivot"]');
    const menuPanelBounds = await required(page, "[data-insert-menu]");
    const selectionLabelBounds = await required(page, "[data-namebox]");
    const selectionBounds = await required(page, "[data-selection]");
    const clientHeaderBounds = await required(page, '[data-cell="E1"]');
    const menuPng = join(dir, "menu.png");
    writeFileSync(menuPng, await page.screenshot());

    // ---- setup state ----
    await open("setup");
    const pivot = await page.evaluate(`[...document.querySelectorAll('.pivot tbody tr')].slice(0, 7).map(tr =>
      [...tr.querySelectorAll('td')].slice(0, 2).map(td => td.innerText.trim()))`);
    const pivotBody = pivot.slice(1, 6);
    const rendered = Object.fromEntries(pivotBody.map(([key, value]) => [key, num(value)]));
    assert.deepEqual(rendered, EXPECTED[lang], "pivot rows match ledger sums");
    assert.deepEqual(pivotBody.map((r) => r[0]), [...pivotBody.map((r) => r[0])].sort((a, b) => a.localeCompare(b, lang)), "pivot rows ascending");
    assert.equal(num(pivot[6][1]), GRAND, "grand total");
    note(`${lang}: pivot rows and grand total match ledger`);
    const editor = await page.evaluate(`({
      rows: document.querySelector('[data-card="rows"] .nm').innerText,
      values: document.querySelector('[data-card="values"] .nm').innerText,
      sum: document.querySelector('[data-sum]').innerText
    })`);
    assert.equal(editor.sum, "SUM");
    assert.equal(editor.rows, lang === "ko" ? "거래처" : "Client");
    assert.equal(editor.values, lang === "ko" ? "매출액" : "Sales");
    const overflow2 = await page.evaluate(`(() => {
      const out = [];
      document.querySelectorAll('.panel *, .pivot td, .tab').forEach(el => { if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1) out.push(el.className + ':' + el.innerText); });
      const p = document.querySelector('[data-editor]');
      if ([...p.children].some(c => c.getBoundingClientRect().bottom > innerHeight)) out.push('editor clipped');
      return out;
    })()`);
    assert.deepEqual(overflow2, [], "no clipped text in editor");
    note(`${lang}: setup state has no clipped text`);
    const rowsB = await required(page, '[data-card="rows"]');
    const valuesB = await required(page, '[data-card="values"]');
    const sumB = round(await page.evaluate(`(() => {
      const r = document.querySelector('[data-sum]').closest('div.field').getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })()`));
    const setupBounds = union([await required(page, '[data-section="rows"]'), await required(page, '[data-section="values"]')]);
    const pivotResultBounds = union([await required(page, '[data-cell="A1"]'), await required(page, '[data-cell="B7"]')]);
    const setupPng = join(dir, "setup.png");
    writeFileSync(setupPng, await page.screenshot());

    Object.assign(manifest, {
      menuBounds, menuPanelBounds, setupBounds, selectionLabelBounds,
      selectionBounds, clientHeaderBounds, rowsCardBounds: rowsB, valuesCardBounds: valuesB, summarizeFieldBounds: sumB, pivotResultBounds,
      pivot: { rows: pivotBody, grandTotal: pivot[6][1] },
      files: {
        "menu.png": { sha256: sha(menuPng), ...pngSize(menuPng) },
        "setup.png": { sha256: sha(setupPng), ...pngSize(setupPng) },
      },
    });
    for (const file of Object.values(manifest.files)) assert.deepEqual([file.width, file.height], [2400, 1440]);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    root[lang] = manifest.files;
  }
  await page.goto(pathToFileURL(join(here, "index.html")).href, "html[data-ready]");
  const rows = await page.evaluate("window.SHEETS_DATA.rows");
  writeFileSync(join(outRoot, "manifest.json"), JSON.stringify({
    sourceKind: "high-fidelity mockup",
    boundary: "Fictional HTML/CSS reproduction of a Google Sheets-style screen. Not connected to Google services, accounts, Chrome profiles or any AI model; no click path was executed against Google Sheets. Annotations and chat UI are rendered elsewhere by real Picky components.",
    references: REFERENCES,
    generatedBy: "tools/product-content/sheets/capture.mjs (fresh headless Chrome over CDP, file:// pages)",
    capturedAt: new Date().toISOString(),
    viewport: VIEWPORT, deviceScaleFactor: 2,
    source: { columns: "date, order id, client, region, owner, item, qty, unit price, sales, status", rows },
    expected: { clientSales: EXPECTED, grandTotal: GRAND },
    checks, files: root,
  }, null, 2) + "\n");
});
console.log(checks.map((c) => `ok  ${c.name}`).join("\n"));
