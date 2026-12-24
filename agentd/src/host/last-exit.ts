import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renameWithRetrySync } from "../platform/atomic-file.js";

/**
 * `<support>/Host/last-exit.json`: why the last Host run ended, when it ended on request. A background Host is not the app's child, so
 * the app cannot see its exit code; a crash writes nothing and leaves the previous run's file. The app reads it when its Host is gone:
 * the run it was attached to (`runId`) stopping with 0 (`stopHost`, a signal from another app's "stop that work", the CLI) is not
 * started again on its own, as an app-child Host that exited 0 is not; 75 (`retireHost`) is followed by the next Host.
 */
export interface HostLastExit {
  runId: string;
  exitCode: number;
  at: string;
}

export function lastExitPath(appSupportDir: string): string {
  return path.join(appSupportDir, "Host", "last-exit.json");
}

/** Best effort: a file that cannot be written leaves the app to treat the exit as a crash, and start the Host again. */
export function writeLastExit(appSupportDir: string, exit: HostLastExit): void {
  try {
    const file = lastExitPath(appSupportDir);
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(exit)}\n`, { mode: 0o600 });
    renameWithRetrySync(temp, file);
  } catch {
    // See above.
  }
}
