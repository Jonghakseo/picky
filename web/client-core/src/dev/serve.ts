import { PageServer } from "../bridge/page-server";
import { ClientCore, type ClientCoreOptions } from "../client-core";
import type { Log } from "../log";
import { openClientStores } from "../sqlite-stores";
import { buildDebugSite } from "./debug-site";

export function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

const printLog: Log = (event, fields = {}) =>
  print(`[client-core] ${event} ${Object.entries(fields).map(([key, value]) => `${key}=${String(value)}`).join(" ")}`);

/** client-core and its page server on a support folder; prints a one-time link and a new one for every line on stdin. */
export async function serve(options: ClientCoreOptions & { pageRoot?: string }): Promise<() => Promise<void>> {
  const site = options.pageRoot ? undefined : await buildDebugSite();
  const core = new ClientCore({ log: printLog, stores: openClientStores(options.supportDir, printLog), ...options });
  const server = new PageServer(core, options.pageRoot ?? site!.root);
  await server.start();
  core.start();
  print(`open: ${server.issueLink()}`);
  print("The link works once, for a minute. Press Enter for a new one, Ctrl-C to stop.");
  process.stdin.on("data", () => print(`open: ${server.issueLink()}`));
  return async () => {
    process.stdin.pause();
    await server.stop();
    await core.stop();
    await site?.remove();
  };
}

export function stopOnSignal(stop: () => Promise<void>): void {
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void stop().finally(() => process.exit(0));
    });
  }
}
