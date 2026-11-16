#!/usr/bin/env node
// Started by the `picky-pi` wrapper for a Cron job run (`runtime/bundled-pi-cli.ts`). The work is in `cli/cron-job-runner.ts`.
import { main } from "./cli/cron-job-runner.js";

main().catch((error: unknown) => {
  process.stderr.write(`picky: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
