#!/usr/bin/env tsx
/** Plugins, Integrations, Memory and Remote access in the Hub's window as it ships, over client-core to a real Host in mock runtime. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import strings from "../../ui/i18n/hub/plugins.json" with { type: "json" };
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { buildDesktop } from "../build.mjs";
import { ok, runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

/** `web-access`, `excalidraw`, `vcc-ko`, `clipboard`. */
const DASHBOARD = PLUGIN_CATALOG.dashboard.pool.map((id) => (strings as unknown as Record<string, { en: string }>)[PLUGIN_CATALOG.plugins.find((plugin) => plugin.id === id)!.title]!.en);
const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-extensions-"));
const host = await startMockHost({ ownsSettings: true });
// Remote access is served to the user's desktop only.
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} } });
const server = new PageServer(core, pageRoot);

async function open(page: Page, name: string): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1020, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is there and connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
  await page.click(`#hub-nav-${name}`);
}
const text = (name: string): string => `(document.querySelector('#hub-page-${name}')?.textContent ?? "")`;

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  const { run, page: client } = await coreClient(core);
  await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
  await runChecks("Hub extensions, end to end", [
    ["plugins: the page draws the Host's catalog", async (page) => {
      await open(page, "plugins");
      await page.until("a card with its words", "document.querySelector('[data-plugin=clipboard] h3')?.textContent === 'Clipboard'", 30_000);
      ok(await page.evaluate("document.querySelector('[data-plugin=auto-name]') === null"), "a retired plugin nobody has is not offered");
    }],
    ["dashboard: its plugin cards are the Host's picks, read without a visit to the Plugins page", async (page) => {
      // parity: P09-010
      await open(page, "dashboard");
      await page.until("four cards", "document.querySelectorAll('#hub-page-dashboard .hd-plugin').length === 4", 30_000);
      same(await page.evaluate("[...document.querySelectorAll('#hub-page-dashboard .hd-plugin strong')].map((node) => node.textContent)"), DASHBOARD);
    }],
    ["memory: the page lists what the daemon has, and deletes it there", async (page) => {
      await run("memory.save", { draft: { scope: "user", topic: "general", title: "Reply in Korean", content: "Always.", tier: "note" } });
      await open(page, "memory");
      await page.until("the memory", `${text("memory")}.includes("Reply in Korean")`, 30_000);
      await page.evaluate("document.querySelector('.hmem-row').click()");
      await page.until("its details", "document.querySelector('.hb-dialog')");
      await page.evaluate("[...document.querySelectorAll('.hb-dialog button')].find((node) => node.textContent.trim() === 'Delete').click()");
      await page.until("the question or the deletion", "document.querySelector('.hb-dialog') === null || [...document.querySelectorAll('.hb-dialog button')].some((node) => node.textContent.trim() === 'Delete')");
      await page.evaluate("[...document.querySelectorAll('.hb-dialog button')].find((node) => node.textContent.trim() === 'Delete')?.click()");
      await page.until("it is gone", `!${text("memory")}.includes("Always.")`, 30_000);
      same((await run("memory.list", {})).entries, []);
    }],
    ["integrations: a server added elsewhere appears by itself", async (page) => {
      // parity: P22-237
      await open(page, "integrations");
      await page.until("the servers were listed", `${text("integrations")}.includes("MCP")`, 30_000);
      await run("mcp.add", { name: "from-elsewhere", configJson: JSON.stringify({ command: "definitely-not-a-program" }), scope: "main" });
      await page.until("the server", `${text("integrations")}.includes("from-elsewhere")`, 60_000);
    }],
    ["remote access: a switch on the page is stored by the Host, and the page follows it", async (page) => {
      // parity: P24-001
      await open(page, "remote");
      await page.until("the Host runs it", "document.querySelector('#hub-page-remote [role=switch]')", 30_000);
      await page.evaluate("document.querySelector('#hub-page-remote [role=switch]').click()");
      await page.until("it came back", "document.querySelector('#hub-page-remote [role=switch]').getAttribute('aria-checked') === 'true'", 30_000);
      const stored = JSON.parse(await readFile(join(host.supportDir, "Settings/settings.json"), "utf8")) as { remoteAccess?: { keepAwake?: boolean } };
      ok(stored.remoteAccess?.keepAwake === true, "the Host stored it");
    }],
  ]);
  client.close();
} finally {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
