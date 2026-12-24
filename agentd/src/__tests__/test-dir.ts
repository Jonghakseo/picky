import { rmSync } from "node:fs";

/**
 * Removes a test's folder. Close what the test opened first: Windows cannot delete an open file. The retries are for what a test
 * cannot close, such as a virus scanner or a child process that is still ending (audit TE-11).
 */
export function removeTestDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
