import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultPickyAppSupportDir } from "../../platform/app-support-dir.js";
import { defaultChromeLocalStatePath, openInChromeCommand } from "../../platform/chrome-browser.js";
import { spawn } from "../../platform/spawn.js";

/**
 * When `picky chrome` cannot reach Chrome because remote debugging is off, Picky opens Chrome's own setting page
 * (chrome://inspect/#remote-debugging) instead of only naming it, so the user turns it on where it already is.
 * Chrome keeps the toggle in its browser-wide Local State (`devtools.remote_debugging.user-enabled`, Chromium's
 * prefs::kDevToolsRemoteDebuggingEnabled), so one look at that file tells whether the toggle is the reason.
 */

export const REMOTE_DEBUGGING_PAGE = "chrome://inspect/#remote-debugging";

/** An agent retries a failed command within seconds; the page opens once in this window, not once per retry. */
const REOPEN_AFTER_MS = 2 * 60_000;

/** Chrome's Local State file. `PICKY_CHROME_LOCAL_STATE` replaces it for tests. */
export function chromeLocalStatePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.PICKY_CHROME_LOCAL_STATE || defaultChromeLocalStatePath({ env });
}

/**
 * Whether the toggle is on in Local State: true or false, or undefined when the file is missing or unreadable
 * (Chrome not installed, or a format Picky does not know), in which case Picky opens nothing.
 */
export async function remoteDebuggingTurnedOn(localStatePath: string): Promise<boolean | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(localStatePath, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const devtools = (parsed as { devtools?: { remote_debugging?: { "user-enabled"?: unknown } } }).devtools;
  return devtools?.remote_debugging?.["user-enabled"] === true;
}

/** Starts `run` and answers whether it exited 0. */
function runOpener(run: { command: string; args: string[] }): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(run.command, run.args, { stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
}

/**
 * Opens the setting page when Local State says remote debugging is off, at most once per REOPEN_AFTER_MS.
 * Answers `{ opened }` when the toggle is off and the page is open in Chrome (now, or by an attempt within
 * REOPEN_AFTER_MS), or undefined when Local State does not say the toggle is off (the failure has another reason, such
 * as Chrome being closed or the user pressing Deny) or when Picky could not open the page.
 */
export async function openRemoteDebuggingSetupIfOff(
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
): Promise<{ opened: boolean } | undefined> {
  if ((await remoteDebuggingTurnedOn(chromeLocalStatePath(env))) !== false) return undefined;
  // `PICKY_CHROME_URL_OPENER` replaces the system opener for tests. Where Picky cannot open Chrome, it only names the page.
  const opener = env.PICKY_CHROME_URL_OPENER
    ? { command: env.PICKY_CHROME_URL_OPENER, args: [REMOTE_DEBUGGING_PAGE] }
    : openInChromeCommand(REMOTE_DEBUGGING_PAGE);
  if (!opener) return undefined;
  const folder = env.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir({ env });
  const marker = join(folder, "chrome-remote-debugging-page-opened");
  try {
    if (now() - (await stat(marker)).mtimeMs < REOPEN_AFTER_MS) return { opened: false };
  } catch {
    // Never opened before.
  }
  // A failed open leaves the guidance without the page: nothing was opened, so the caller names it for the user.
  if (!(await runOpener(opener))) return undefined;
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(marker, new Date(now()).toISOString());
  } catch {
    // Without the marker a retry may open the page again; the page itself was opened.
  }
  return { opened: true };
}
