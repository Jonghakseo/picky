/** The Settings page on client-core's topics (../../src/hub/pages/settings.tsx). What it draws is checked in web/ui. */
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const dock = (version: number): unknown => ({ entries: [], rows: {}, canEdit: true, archived: { count: 2, version }, folders: { pinned: ["/work/pinned"], recent: ["/work/recent"], frequent: [] }, canEditFolders: true });

async function openSettings(page: Page, hub: HubPageDriver): Promise<void> {
  await hub.open();
  await hub.set("connection", HOST);
  await hub.settings();
  await page.click("#hub-nav-settings");
  await page.until("the settings", "document.querySelectorAll('.hs-group').length === 7");
}
const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map(({ args }) => args)`);

export const checks: HubCheck[] = [
  ["settings: nothing is asked of the user and nothing is said when the page opens", async (page, hub) => {
    await openSettings(page, hub);
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 200))");
    same(await page.evaluate("document.querySelector('#hub-notice')"), null);
  }],
  ["settings: the archive is read page after page, and again when it changed", async (page, hub) => {
    // parity: P10-096
    await hub.open();
    await hub.set("connection", HOST);
    await hub.settings();
    await page.evaluate(`__hub.source.answer = (name, args) => name !== "archive.list" ? undefined : { ok: true, value: args.after ? { rows: [{ id: "b", title: "Second" }], version: 1, next: null } : { rows: [{ id: "a", title: "First" }], version: 1, next: "a" } }`);
    await page.click("#hub-nav-settings");
    await hub.set("dock", dock(1));
    await page.until("both pages were read", "__hub.source.sent.filter(({ name }) => name === 'archive.list').length === 2");
    same(await sent(page, "archive.list"), [{}, { after: "a" }]);
    await page.until("two are listed", "/\\b2\\b/.test([...document.querySelectorAll('#hub-settings-workspace button')].map((node) => node.textContent).join(' '))");
    await hub.set("dock", dock(2));
    await page.until("read again", "__hub.source.sent.filter(({ name }) => name === 'archive.list').length === 4");
  }],
  ["settings: a refusal of the Host is shown in the card and the control goes back", async (page, hub) => {
    // parity: P10-002
    await openSettings(page, hub);
    await page.evaluate("__hub.source.answer = (name) => name === 'settings.change' ? { ok: false, error: { code: 'appSettingsWriteFailed', message: 'The disk is full.', uncertain: false } } : undefined");
    const toggle = "[...document.querySelectorAll('.hb-row')].find((node) => node.textContent.includes('Show Picky Cursor')).querySelector('[role=switch]')";
    await page.evaluate(`${toggle}.click()`);
    await page.until("the reason", "document.querySelector('.hs-page').textContent.includes('The disk is full.')");
    same(await page.evaluate(`${toggle}.getAttribute('aria-checked')`), "true");
    ok((await sent(page, "settings.change")).length === 1, "it is not sent again");
  }],
];
