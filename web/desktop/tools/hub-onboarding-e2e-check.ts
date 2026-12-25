#!/usr/bin/env tsx
/** First-run setup as it ships, over client-core to a real Host on a new folder: what the Host keeps of it, and what a second start shows. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { HostClient } from "../../client-core/src/host/host-client";
import { FakeShell } from "../../client-core/src/testing/fake-shell";
import { buildDesktop } from "../build.mjs";
import { ok, runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const pageRoot = await mkdtemp(join(tmpdir(), "picky-hub-onboarding-"));
const host = await startMockHost({ ownsSettings: true, isNewUser: true });
const starts: Array<{ core: ClientCore; server: PageServer }> = [];
const realRequest = HostClient.prototype.request;

async function start(): Promise<{ core: ClientCore; server: PageServer; shell: FakeShell }> {
  const shell = new FakeShell();
  shell.allowed = [{ id: "microphone", isGranted: true }];
  const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} }, shell, samplePages: join(pageRoot, "onboarding") });
  const server = new PageServer(core, pageRoot);
  starts.push({ core, server });
  await server.start();
  core.start();
  return { core, server, shell };
}

async function openHub(page: Page, server: PageServer): Promise<void> {
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.size(1020, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  await page.open(`${await page.evaluate("location.origin")}/hub.html`);
  await page.until("the window is connected", "document.querySelector('.hb') && !document.querySelector('#hub-connection')", 30_000);
}
const said = (page: Page, words: string): Promise<void> => page.until(words, `document.querySelector(".hb")?.innerText.includes(${JSON.stringify(words)})`, 30_000);
const press = (page: Page, text: string): Promise<unknown> => page.evaluate(`[...document.querySelectorAll(".ob button")].find((node) => node.textContent === ${JSON.stringify(text)}).click()`);
const saved = async (): Promise<unknown> => (JSON.parse(await readFile(join(host.supportDir, "Settings", "settings.json"), "utf8")) as { onboardingProgress: unknown }).onboardingProgress;

try {
  await buildDesktop({ outDir: pageRoot });
  await runChecks("First-run setup, end to end", [
    ["a new user is led from the account to the sample page, and it is remembered", async (page) => {
      // parity: P26-045, P26-055, P26-080
      const { core, server, shell } = await start();
      // The Host took the language of this computer.
      await (await coreClient(core)).run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
      await openHub(page, server);
      await said(page, "Start your first task with Picky");
      same(shell.calls, [["openWindow", { kind: "hub", page: "conversation" }]]);
      // The mock runtime has no model, and no test signs in to a service: from here on there is one.
      HostClient.prototype.request = function (this: HostClient, command, options) {
        if (command.type !== "listMainAgentModels") return realRequest.call(this, command, options);
        const frame = { type: "mainAgentModelsSnapshot", models: [{}] };
        return Promise.resolve().then(() => {
          (this as unknown as { handlers: { onFrame(frame: unknown): void } }).handlers.onFrame(frame);
          return frame;
        });
      };
      core.reconnectHost();
      await said(page, "You're all set");
      await press(page, "Open sample page");
      await said(page, "Make a request with Quick Input");
      const [name, file] = shell.calls.at(-1)! as [string, string];
      same(name, "openFile");
      const sample = await readFile(file, "utf8");
      ok(sample.includes("Four days in Seoul") && sample.includes("<kbd>Ctrl twice</kbd>"), "the page is there and names a key of this keyboard");
      for (const end = Date.now() + 10_000; JSON.stringify(await saved().catch(() => null)) !== '{"practiceStarted":true}';) {
        if (Date.now() > end) throw new Error(`not saved: ${JSON.stringify(await saved().catch(String))}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }],
    ["a second start goes on with the practice, and an ended setup does not come back", async (page) => {
      // parity: P26-059, P26-089
      const next = async (): Promise<Awaited<ReturnType<typeof start>>> => {
        const { core, server } = starts.at(-1)!;
        await server.stop();
        await core.stop();
        return await start();
      };
      const second = await next();
      await openHub(page, second.server);
      await said(page, "Make a request with Quick Input");
      await press(page, "Skip practice and start using Picky");
      await page.until("the pages", "document.querySelector('.hb-sidebar') && !document.querySelector('.ob')");
      const third = await next();
      await openHub(page, third.server);
      await page.until("the pages", "document.querySelector('.hb-sidebar')");
      await new Promise((resolve) => setTimeout(resolve, 500));
      same([await page.evaluate("document.querySelector('.ob')"), third.shell.calls, await saved()], [null, [], { completion: "skipped", practiceStarted: true }]);
    }],
  ]);
} finally {
  HostClient.prototype.request = realRequest;
  for (const { core, server } of starts) {
    await server.stop();
    await core.stop();
  }
  await host.stop();
  await rm(pageRoot, { recursive: true, force: true });
}
