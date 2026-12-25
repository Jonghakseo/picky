#!/usr/bin/env tsx
/**
 * `pnpm --dir web/desktop run dev`: a mock Host, client-core and this page, and a link to open (the HUD; the Hub is `/hub.html` in the same tab). Three Pickles to begin with. It
 * never touches the user's Picky.
 *
 * `-- --support-dir DIR` uses a Host that already runs on that folder instead. Picky.app may still have to hand it the dock layout, so this
 * page does not.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ClientCore } from "../../client-core/src/client-core";
import { print, serve, stopOnSignal } from "../../client-core/src/dev/serve";
import { buildDesktop } from "../build.mjs";
import { coreClient, startMockHost } from "./mock-host";

const { values } = parseArgs({ args: process.argv.slice(2).filter((argument) => argument !== "--"), options: { "support-dir": { type: "string" } } });
const { outDir } = await buildDesktop({ dev: true });
const mock = values["support-dir"] ? undefined : await startMockHost({ ownsSettings: true });
const supportDir = mock?.supportDir ?? resolve(values["support-dir"]!);
if (mock) {
  const core = new ClientCore({ supportDir, seedHostStores: true });
  core.start();
  const { run, page } = await coreClient(core);
  for (const text of ["Show me the first demo Pickle", "Check the order of the dock", "[mock:ask] May I go on?"]) print(`created ${(await run("pickle.create", { cwd: supportDir, text })).sessionId}`);
  page.close();
  await core.stop();
}
const stop = await serve({ supportDir, pageRoot: outDir, seedHostStores: mock !== undefined });
stopOnSignal(async () => {
  await stop();
  await mock?.stop();
});
