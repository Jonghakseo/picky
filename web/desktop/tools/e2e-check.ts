#!/usr/bin/env tsx
/**
 * From a tab to the Host and back: the shipped page, client-core's page server, and a real Host with real Pickle daemons in mock
 * runtime. `pnpm --dir web/desktop run check:e2e`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { buildDesktop } from "../build.mjs";
import { driver, openCheckTab } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const pageRoot = await mkdtemp(join(tmpdir(), "picky-desktop-e2e-"));
const host = await startMockHost();
// This Host belongs to the page alone, as on a machine without Picky.app, so client-core hands it an empty layout.
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true });
const server = new PageServer(core, pageRoot);
/** What the shell's preload script gives the page, as far as this needs it. */
const BRIDGE = "window.pickyHud = { display: 'browser', home: '/', onPointer: () => () => {}, setHitShapes() {}, setShown() {}, setKeyboard() {}, openExternal() {}, onFlush: (flush) => { globalThis.__flush = flush; } }";
const row = (id: string): string => `[data-row="${id}"]`;
const dockOrder = (page: Page): Promise<string[]> => page.evaluate("[...document.querySelectorAll('.dock-list [data-row]')].map((node) => node.dataset.row)");

async function openPage(page: Page): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1280, 860);
  await page.open(`${server.issueLink()}`).catch(() => {});
  await page.until("the dock is there", "document.querySelector('.hud[data-ready] .dock')", 30_000);
}

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  const { run, page: client } = await coreClient(core);
  const dock = () => client.client.state("dock");
  client.client.subscribe("dock", () => {});
  const first = (await run("pickle.create", { cwd: host.supportDir, text: "Look at the checkout" })).sessionId;
  const second = (await run("pickle.create", { cwd: host.supportDir, text: "Write the notes" })).sessionId;
  const settled = async (what: string, done: () => boolean): Promise<void> => {
    for (const end = Date.now() + 30_000; !done();) {
      if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await settled("both Pickles finished their first turn, unread", () => [first, second].every((id) => dock()?.rows[id]?.status === "completed" && dock()?.rows[id]?.unread) && dock()?.canEdit === true);

  await runChecks("end to end", [
    ["a page lists the Pickles, opens one, reads it, sends to it and shows the answer; a second page shows the same", async (page) => {
      // parity: P02-131, P02-135, P03-105, P04-036, P04-048, P05-042, P05-049, P05-052, P05-053, P05-123
      await openPage(page);
      same(await dockOrder(page), [first, second]);
      const unread = (id: string): Promise<boolean> => page.evaluate(`document.querySelector('${row(id)} .dock-dot.is-unread') !== null`);
      same([await unread(first), await unread(second)], [true, true]);
      await page.click(row(first));
      await page.until("the conversation shows", `document.querySelector('[data-card="${first}"] .msgs')?.textContent.includes("Look at the checkout")`);
      await page.until("its dot went", `document.querySelector('${row(first)} .dock-dot') === null`);
      same(await unread(second), true);
      await page.until("the composer has the keyboard", "document.activeElement?.matches('.composer-editor')");
      await page.type("Is the total right?");
      await page.key("Enter", { keyCode: 13, text: "\r" });
      await page.until("the answer arrived", "document.querySelector('.msgs').textContent.includes('Mock response to: Is the total right?')", 30_000);
      await page.until("and is in view", "(() => { const node = document.querySelector('.room-scroll'); return node.scrollHeight - node.scrollTop - node.clientHeight <= 2; })()");
      same(await page.evaluate("document.querySelector('.composer-editor').value"), "");
      await page.until("the open card stays read", `document.querySelector('${row(first)} .dock-dot') === null`);

      const other = driver(await openCheckTab());
      try {
        await openPage(other);
        same(await dockOrder(other), [first, second]);
        // Both pages are this display's: the open card is part of what they share.
        await other.until("the same card with the same answer", `document.querySelector('[data-card="${first}"] .msgs')?.textContent.includes('Mock response to: Is the total right?')`);
        await other.until("the same marks", `document.querySelector('${row(first)} .dock-dot') === null && document.querySelector('${row(second)} .dock-dot.is-unread') !== null`);
        await other.click(".hud-card-close");
        await page.until("closed here too", "document.querySelector('[data-card]') === null");
      } finally {
        await other.close();
      }
    }],
    ["a row dragged above another stays there once the Host answered, for every page", async (page) => {
      // parity: P04-087, P05-129, P22-013
      await openPage(page);
      await page.move(await page.centre(".dock-utilities"));
      await page.until("the dock is open", "document.querySelector('.dock.is-expanded')");
      const from = await page.centre(row(second));
      const to = { x: from.x, y: (await page.box(row(first))).y - 8 };
      await page.drag(from, to);
      await page.mouse("mouseReleased", to);
      await settled("the Host stored it", () => JSON.stringify(dock()?.entries.map((entry) => entry.kind === "session" && entry.id)) === JSON.stringify([second, first]));
      same(await dockOrder(page), [second, first]);
    }],
    ["what was typed and not sent is there when the card opens again", async (page) => {
      // parity: P02-148
      await openPage(page);
      await page.click(row(second));
      await page.until("typing", "document.activeElement?.matches('.composer-editor')");
      await page.type("half a thought");
      await page.click(".hud-card-close");
      await page.until("closed", "document.querySelector('[data-card]') === null");
      await page.click(row(second));
      await page.until("the draft is back", "document.querySelector('.composer-editor')?.value === 'half a thought'");
    }],
    ["what was typed right before Picky quits is with client-core when the page says that it is ready to go", async (page) => {
      // parity: P22-097
      // Quitting destroys the window without a word to its page; the shell asks first (windows/shell/src/last-words.ts).
      const { identifier } = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: BRIDGE }) as { identifier: string };
      // Its card is open since the check before.
      await openPage(page);
      await page.until("typing", "document.activeElement?.matches('.composer-editor') && document.querySelector('[data-card]:not(.is-opening)')");
      await page.evaluate("(() => { const node = document.querySelector('.composer-editor'); node.value = 'last words'; node.dispatchEvent(new InputEvent('input', { bubbles: true })); return globalThis.__flush().then(() => true); })()");
      let draft: string | undefined;
      client.client.subscribe(`draft/${second}`, (state) => { draft ??= state.text; })();
      same(draft, "last words");
      await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }],
    ["a folder in the New popover starts a Pickle whose card opens", async (page) => {
      // parity: P05-154
      await openPage(page);
      const before = await dockOrder(page);
      await page.click(".dock-utilities .is-new");
      await page.until("the folder is listed", "document.querySelector('.hud-folder-start')");
      await page.click(".hud-folder-start");
      await page.until("its card opened", `!${JSON.stringify(before)}.includes(document.querySelector('[data-card]')?.dataset.card ?? ${JSON.stringify(before[0])})`, 60_000);
      same((await dockOrder(page)).slice(0, -1), before);
    }],
    ["archiving takes the row away and Undo brings it back", async (page) => {
      // parity: P05-187, P05-057
      await openPage(page);
      await page.click(row(first));
      await page.until("the card is open", `document.querySelector('[data-card="${first}"] .hdr-archive')`);
      await page.click(".hdr-archive");
      await page.until("it left the dock", `document.querySelector('${row(first)}') === null`, 60_000);
      same(await page.evaluate("document.querySelector('[data-card]') === null"), true);
      await page.until("undo is offered", "document.querySelector('.hud-toast button')", 30_000);
      await page.click(".hud-toast button");
      await page.until("it is back", `document.querySelector('${row(first)}')`, 60_000);
      ok((await dockOrder(page)).includes(second), "the other one never left");
    }],
    ["the archived list restores a Pickle and deletes one for good", async (page) => {
      // parity: P03-195, P03-196
      const [kept, dropped] = [(await run("pickle.create", { cwd: host.supportDir })).sessionId, (await run("pickle.create", { cwd: host.supportDir })).sessionId];
      await settled("both are there", () => [kept, dropped].every((id) => dock()?.rows[id] !== undefined));
      for (const sessionId of [kept, dropped]) await run("session.archive", { sessionId, mode: "stopThenArchive" });
      await openPage(page);
      await page.click(".dock-utilities .is-archive");
      await page.until("both rows", "document.querySelectorAll('.pn-archived li').length === 2");
      // The one archived last is first.
      const button = (index: number): string => `document.querySelector('.pn-archived li').querySelectorAll('button')[${index}]`;
      await page.evaluate(`${button(1)}.click()`);
      await page.until("it asks again", `${button(1)}.hasAttribute('data-armed')`);
      await page.evaluate(`${button(1)}.click()`);
      await page.until("one is left", "document.querySelectorAll('.pn-archived li').length === 1", 30_000);
      await page.evaluate(`${button(0)}.click()`);
      await page.until("the other is back in the dock", `document.querySelector('${row(kept)}')`, 60_000);
      same((await dockOrder(page)).includes(dropped), false);
    }],
    ["the composer's questions reach the Pickle's runtime, and a tool call its session file", async (page) => {
      // parity: P02-179, P02-218
      const asked = async (name: "session.slashCommands" | "session.runtimeOptions"): Promise<unknown> => run(name, { sessionId: second });
      ok(Array.isArray((await asked("session.slashCommands") as { commands: unknown[] }).commands), "commands");
      await asked("session.runtimeOptions");
      await openPage(page);
      await page.click(row(second));
      await page.until("the card", "document.querySelector('.settings-chip')");
      await page.click(".settings-chip");
      await page.until("the settings", "document.querySelector('.st .st-row')");
      // The context line asks the Host about a folder that is no repository.
      same(await page.evaluate("[document.querySelector('.cx-line') !== null, document.querySelector('.cx-remote')]"), [true, null]);
    }],
  ]);
  client.close();
} finally {
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
