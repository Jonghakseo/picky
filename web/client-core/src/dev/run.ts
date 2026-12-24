/**
 * `pnpm --dir web/client-core run dev -- --support-dir <dir> [--page-root <dir>] [--build-id <id>] [--seed]`
 *
 * client-core on a Host that already runs on that support folder. `--seed` lets it hand an empty dock layout to a Host that has
 * none; without it the dock of such a Host stays read-only, and Picky.app keeps its chance to hand over the real one.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { serve, stopOnSignal } from "./serve";

const { values } = parseArgs({
  // pnpm passes the `--` that separates its own arguments on.
  args: process.argv.slice(2).filter((argument, index) => !(index === 0 && argument === "--")),
  options: {
    "support-dir": { type: "string" },
    "page-root": { type: "string" },
    "build-id": { type: "string" },
    seed: { type: "boolean", default: false },
  },
});
if (!values["support-dir"]) throw new Error("--support-dir <dir> is required: the folder that holds agentd-connection.json");

stopOnSignal(await serve({
  supportDir: resolve(values["support-dir"]),
  seedHostStores: values.seed,
  ...(values["page-root"] ? { pageRoot: resolve(values["page-root"]) } : {}),
  ...(values["build-id"] ? { expectedBuildId: values["build-id"] } : {}),
}));
