#!/usr/bin/env tsx
/** The Statistics, Vault and Dashboard pages as they ship, over client-core to a real Host in mock runtime. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { HostClient, type HostFrame } from "../../client-core/src/host/host-client";
import { buildDesktop } from "../build.mjs";
import { runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-records-e2e-"));
const host = await startMockHost({ ownsSettings: true });
// The Host lists its Vault only to a client that shows waiting uses.
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} } });
const server = new PageServer(core, pageRoot);
/** Another client of the same Host, which adds an item as the Mac app does: its value is its own affair. */
let isConnected = false;
const other = new HostClient({
  supportDir: host.supportDir, registration: () => ({ profile: "desktop", capabilities: ["sessionProjectionV2", "vault"] }),
  handlers: { onStatus: (status) => { isConnected = status === "connected"; }, onRegistering: () => {}, onFrame: () => {} },
});
const itemsOnHost = async (): Promise<Array<{ name: string; enabled: boolean }>> => (await other.request({ type: "listVaultItems" }) as HostFrame & { items: Array<{ name: string; enabled: boolean }> }).items;

async function openPage(page: Page, name: string): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1020, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is there and connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
  await page.click(`#hub-nav-${name}`);
}

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  other.start();
  const { run, page: client } = await coreClient(core);
  await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
  for (const end = Date.now() + 30_000; !isConnected;) {
    if (Date.now() > end) throw new Error("the second client did not connect");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await runChecks("Hub records, end to end", [
    ["vault: an item another client adds appears, and a switch on the page changes it on the Host", async (page) => {
      // parity: P25-001
      await openPage(page, "vault");
      await page.until("the empty Vault", "document.querySelector('#hub-page-vault .vt-nothing')", 30_000);
      await other.send({ type: "createVaultItem", item: { id: "deploy", name: "Deploy token", kind: "token", target: { hosts: ["api.example.com"] } } });
      await page.until("the item", "document.querySelector('#hub-page-vault .vt-list')?.textContent.includes('Deploy token')");
      same((await itemsOnHost()).map(({ enabled }) => enabled), [true]);
      await page.evaluate("document.querySelector('#hub-page-vault .vt-list [role=switch]').click()");
      await page.until("it is off", "document.querySelector('#hub-page-vault .vt-list [role=switch]')?.getAttribute('aria-checked') === 'false'");
      for (const end = Date.now() + 10_000; (await itemsOnHost())[0]?.enabled !== false;) if (Date.now() > end) throw new Error("the Host still has it on");
    }],
    ["statistics and dashboard: a Pickle of the Host is in both", async (page) => {
      await run("pickle.create", { cwd: host.supportDir, text: "Hello" });
      await openPage(page, "dashboard");
      await page.until("its day in the calendar", "document.querySelector('#hub-page-dashboard .hd-activity')", 30_000);
      await page.click("#hub-nav-statistics");
      await page.until("the statistics", "document.querySelector('#hub-page-statistics .st-footer')");
      await page.click("#hub-statistics-tab-badges");
      await page.until("the badges", "document.querySelector('#hub-page-statistics .st-panel')?.textContent.includes('Pickle')");
    }],
  ]);
  client.close();
} finally {
  other.stop();
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
