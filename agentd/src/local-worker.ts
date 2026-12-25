import { createRequire } from "node:module";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, type WorkerOptions } from "node:worker_threads";

/**
 * Starts a worker thread for the module `name` next to the caller (`base`: its `import.meta.url`), with `workerData`.
 *
 * The packaged Host runs compiled JavaScript and starts it directly. Under tsx (the dev Host, the tests) a worker does not inherit tsx's
 * loader hooks, so a relative `.js` import of a `.ts` file fails in it: the worker first registers tsx itself, then imports the
 * TypeScript entry. `tsxApi` and `entry` are then in `workerData` too.
 */
export function startLocalWorker(base: string, name: string, workerData: Record<string, unknown>, options: Pick<WorkerOptions, "resourceLimits"> = {}): Worker {
  const extension = extname(fileURLToPath(base));
  const entry = new URL(`./${name}${extension}`, base);
  if (extension !== ".ts") return new Worker(entry, { ...options, workerData });
  const tsxApi = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href;
  const bootstrap = [
    'const { workerData } = require("node:worker_threads");',
    "(async () => {",
    "  (await import(workerData.tsxApi)).register();",
    "  await import(workerData.entry);",
    "})().catch((error) => setImmediate(() => { throw error; }));",
  ].join("\n");
  return new Worker(bootstrap, { ...options, eval: true, workerData: { ...workerData, tsxApi, entry: entry.href } });
}
