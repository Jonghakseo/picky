#!/usr/bin/env tsx
/** The Hub's window as it ships, over client-core to a real Host in mock runtime that keeps the settings itself, as on Windows. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { buildDesktop } from "../build.mjs";
import { driver, openCheckTab } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-e2e-"));
const host = await startMockHost({ ownsSettings: true });
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"] });
const server = new PageServer(core, pageRoot);

/** The link signs the tab in and shows the HUD; the Hub is its neighbor. */
async function openHub(page: Page): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1020, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is there and connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
}
const control = (title: string, role: string): string => `[...document.querySelectorAll('.hb-row')].find((node) => node.querySelector('.hb-row-title')?.firstChild.textContent === ${JSON.stringify(title)})?.querySelector('[role=${role}]')`;
async function press(page: Page, expression: string): Promise<void> {
  await page.until("the control is there", expression);
  await page.click(await page.evaluate(`(() => { const node = ${expression}; node.scrollIntoView({ block: "center" }); const { x, y, width, height } = node.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`));
}
const stored = async (): Promise<Record<string, any>> => JSON.parse(await readFile(join(host.supportDir, "Settings/settings.json"), "utf8")) as Record<string, any>;

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  const { run, page: client } = await coreClient(core);
  await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
  await runChecks("Hub, end to end", [
    ["it opens on the conversation, moves between pages, and keeps what was open on each", async (page) => {
      // parity: P10-192, P10-193, P10-195
      await openHub(page);
      same(await page.evaluate("document.querySelector('.hb-page:not([data-hidden])').id"), "hub-page-conversation");
      await page.click("#hub-nav-settings");
      await page.until("the settings", "document.querySelectorAll('.hs-group').length === 7");
      await page.evaluate("document.querySelector('.hs-page').scrollTop = 900");
      await page.click("#hub-nav-guides");
      await page.evaluate("location.hash = 'picky://hub/settings'");
      await page.until("a link brings it back", "document.querySelector('#hub-page-settings:not([data-hidden])')");
      same(await page.evaluate("document.querySelector('.hs-page').scrollTop"), 900);
      await page.click("#hub-nav-settings");
      await page.until("choosing it again goes to its top", "document.querySelector('.hs-page').scrollTop === 0");
    }],
    ["a setting changed here is stored by the Host and comes back to this window and another one", async (page) => {
      // parity: P10-002, P10-216, P10-218
      await openHub(page);
      const other = driver(await openCheckTab());
      try {
        await openHub(other);
        await page.click("#hub-nav-settings");
        await press(page, control("Show Picky Cursor", "switch"));
        await page.until("it is off", `${control("Show Picky Cursor", "switch")}.getAttribute("aria-checked") === "false"`);
        for (const end = Date.now() + 15_000; (await stored()).cursor?.showPiCursor !== false;) if (Date.now() > end) throw new Error("the Host did not store it");
        await other.click("#hub-nav-settings");
        await other.until("off there too", `${control("Show Picky Cursor", "switch")}?.getAttribute("aria-checked") === "false"`);
        await page.click("#hub-appearance-light");
        for (const window of [page, other]) await window.until("light", "document.documentElement.dataset.theme === 'light'");
        await run("settings.change", { changes: [{ path: ["fontScales", "app"], value: 1.2 }] });
        for (const window of [page, other]) await window.until("larger text", "getComputedStyle(document.documentElement).getPropertyValue('--hud-font-scale') === '1.2'");
      } finally {
        await other.close();
      }
    }],
    ["Esc in another window of Picky leaves the dialog of this one open", async (page) => {
      // parity: P12-160
      await openHub(page);
      const other = driver(await openCheckTab());
      try {
        await openHub(other);
        for (const window of [page, other]) {
          await window.click("#hub-quit");
          await window.until("its dialog", "document.querySelector('.hb-dialog')");
        }
        await other.key("Escape");
        await other.until("the other one's is closed", "!document.querySelector('.hb-dialog')");
        await page.evaluate("new Promise((resolve) => setTimeout(resolve, 1_000))");
        same(await page.evaluate("Boolean(document.querySelector('.hb-dialog')) && !document.querySelector('.hb-modal').hasAttribute('data-leaving')"), true);
        await page.key("Escape");
        await page.until("its own Esc closes it", "!document.querySelector('.hb-dialog')");
      } finally {
        await other.close();
      }
    }],
    ["it says when the Host is gone, keeps a change made meanwhile, and stores it when the Host is back", async (page) => {
      await openHub(page);
      await page.click("#hub-nav-settings");
      await page.until("the settings", "document.querySelector('.hs-page')");
      await host.pause();
      await page.until("it says so", "document.querySelector('#hub-connection')", 30_000);
      ok(await page.evaluate("document.querySelector('.hs-page') !== null"), "the settings stay on the page");
      const cursor = control("Show Picky Cursor", "switch");
      const before = await page.evaluate(`${cursor}.getAttribute("aria-checked")`) as string;
      const after = before === "true" ? "false" : "true";
      await press(page, cursor);
      await page.until("the new value shows at once", `${cursor}.getAttribute("aria-checked") === "${after}"`);
      same(String((await stored()).cursor?.showPiCursor ?? true), before);
      await host.resume();
      await page.until("connected again", "!document.querySelector('#hub-connection') && document.querySelector('#hub-notice')?.textContent === 'Connected to the Picky service again'", 90_000);
      for (const end = Date.now() + 15_000; String((await stored()).cursor?.showPiCursor) !== after;) if (Date.now() > end) throw new Error("the Host did not store the change that waited");
      same(await page.evaluate(`${cursor}.getAttribute("aria-checked")`), after);
    }],
    ["changes made while the Host is gone that it then refuses are each told, and the one beside them holds", async (page) => {
      await openHub(page);
      await page.click("#hub-nav-settings");
      const field = (index: number): string => `[...document.querySelectorAll('#hub-settings-advanced .hb-row input')][${index}]`;
      await page.until("the fields", field(1));
      await host.pause();
      await page.until("it says so", "document.querySelector('#hub-connection')", 30_000);
      const [program, folder] = [join(pageRoot, "gone", "pi"), join(pageRoot, "gone")];
      const type = async (index: number, text: string): Promise<void> => {
        await press(page, field(index));
        await page.type(text);
      };
      await type(0, program);
      await type(1, folder);
      await page.key("Enter", { keyCode: 13, text: "\r" });
      const cursor = control("Show Picky Cursor", "switch");
      const after = await page.evaluate(`${cursor}.getAttribute("aria-checked")`) === "true" ? "false" : "true";
      await press(page, cursor);
      await page.until("all three show at once", `${cursor}.getAttribute("aria-checked") === "${after}" && ${field(1)}.value === ${JSON.stringify(folder)}`);
      await host.resume();
      const lines = "(document.querySelector('#hub-notice')?.textContent.split('\\n') ?? [])";
      await page.until("both are told", `!document.querySelector('#hub-connection') && ${lines}.length === 2`, 90_000);
      const told = await page.evaluate(lines) as string[];
      ok(told.some((line) => line.endsWith(program)) && told.some((line) => line.endsWith(folder)), told.join(" | "));
      await page.until("the old values are back", `${field(0)}.value === "" && ${field(1)}.value === ""`);
      for (const end = Date.now() + 15_000; String((await stored()).cursor?.showPiCursor) !== after;) if (Date.now() > end) throw new Error("the Host did not store the change beside them");
      same([(await stored()).piBinaryPath ?? "", (await stored()).piCodingAgentDir ?? ""], ["", ""]);
    }],
  ]);
  client.close();
} finally {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
