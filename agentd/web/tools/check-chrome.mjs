import { once } from "node:events";
import { accessSync, constants, rmSync } from "node:fs";

export const CHROME = process.env.PICKY_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
try {
  accessSync(CHROME, constants.X_OK);
} catch {
  throw new Error(`Cannot run Chrome at ${CHROME}. Install Google Chrome or set PICKY_CHROME_PATH to its executable.`);
}

// A fixed delay can delete a live profile and leave Node waiting on Chrome for minutes under load.
export async function stopChrome(chrome, profile) {
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, "exit");
    const deadline = setTimeout(() => chrome.kill("SIGKILL"), 5_000);
    try {
      chrome.kill("SIGTERM");
      await exited;
    } finally {
      clearTimeout(deadline);
    }
  }
  // Helpers can inherit the pipes even after the browser process has exited.
  for (const stream of chrome.stdio) stream?.destroy();
  rmSync(profile, { recursive: true, force: true });
}
