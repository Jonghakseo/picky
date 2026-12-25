/** What the checks of a Pickle's windows share: the shipped pages behind client-core's page server, on a real Host in mock runtime, with a shell that writes down what it is asked. */
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import type { WindowTopic } from "../../client-core/src/page/protocol";
import { FakeShell } from "../../client-core/src/testing/fake-shell";
import { buildDesktop } from "../build.mjs";
import type { Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

export const CTRL = 2;

export async function startDocuments() {
  const pageRoot = await mkdtemp(join(tmpdir(), "picky-documents-page-"));
  const work = await realpath(await mkdtemp(join(tmpdir(), "picky-documents-work-")));
  const host = await startMockHost({ ownsSettings: true });
  const shell = new FakeShell();
  // The mock runtime has no AI account: with a shell that reports its permissions, first-run setup would hold every message back.
  const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"], shell, presenter: { onUnacknowledged: () => {} }, environment: { ...process.env, PICKY_SKIP_ONBOARDING: "1" } });
  const server = new PageServer(core, pageRoot);
  await buildDesktop({ outDir: pageRoot, dev: true });
  await server.start();
  core.start();
  const { run, page: client } = await coreClient(core);
  await run("settings.change", { changes: [{ path: ["appLanguage"], value: "en" }] });
  const settled = async (what: string, done: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> => {
    for (const end = Date.now() + ms; !(await done());) {
      if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return {
    host, core, shell, work, run, client: client.client, settled,
    async open(page: Page, address: string, { width, height } = { width: 1180, height: 760 }): Promise<void> {
      await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
      await page.size(width, height);
      await page.send("Page.navigate", { url: "about:blank" });
      await page.open(server.issueLink(address)).catch(() => {});
      await page.until("the window is there and connected", "document.querySelector('#document[data-ready]') && !document.querySelector('#document-connection')", 30_000);
    },
    /** Whether a page still has the window's topic: nobody watches one whose window closed. */
    requests: (topic: WindowTopic): Promise<number> => new Promise((resolve) => {
      const stop = client.client.subscribe(topic, ({ requests }) => { resolve(requests.length); queueMicrotask(() => stop()); });
    }),
    async stop(): Promise<void> {
      client.close();
      await server.stop();
      await core.stop();
      await host.stop();
      for (const folder of [pageRoot, work]) await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}
export type Documents = Awaited<ReturnType<typeof startDocuments>>;

/** Git as nobody's own configuration changes it. */
export const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await promisify(execFile)("git", ["-c", "user.name=Check", "-c", "user.email=check@example.com", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

/** The window is or is not the one the user works in. Chrome's emulation keeps the page focused, so the page is told as the system would. */
export const setActive = (page: Page, isActive: boolean): Promise<void> => page.evaluate(`window.dispatchEvent(new Event(${JSON.stringify(isActive ? "focus" : "blur")}))`);

/** A closing window. Chrome lets the page before end its work in the background, where it would still take a request meant for the next one. */
export async function leave(page: Page): Promise<void> {
  await page.send("Page.navigate", { url: "about:blank" });
  await new Promise((resolve) => setTimeout(resolve, 500));
}
