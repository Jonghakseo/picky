/**
 * The process a desktop shell starts: client-core, the pages' server, and the Host as its child.
 *
 *     node main.js --support-dir <folder> --pages <folder> --agentd <folder> [--product]     starts the Host
 *     node main.js --support-dir <folder> --pages <folder> --attach                          uses one that runs
 *
 * The same from the environment: PICKY_APP_SUPPORT_DIR, PICKY_CLIENT_PAGES, PICKY_AGENTD_ROOT, PICKY_CLIENT_PRODUCT=1, and for the Host
 * PICKY_NODE_PATH and PICKY_AGENTD_PORT. `--product` is for the one client that is the user's Picky on this computer: it hands an empty
 * dock to a new Host, and it may take the user's notices (`presenter`). Any other leaves both to the one that is.
 *
 * It talks with the shell over stdin and stdout, one JSON object per line (types in `shell/stdio.ts`); its log goes to stderr.
 *
 * To the shell:
 * - `{type:"ready", protocol, url, link}`: the pages are served. `link` signs one window in, once, within a minute. The Host may still start.
 * - `{type:"host", state}`: how the Host is, at every change; the pages see the same as `connection.service`.
 * - `{type:"call", id, method, args}`: a method of `ShellPort`, answered with `{type:"answer", id, value}` or `{type:"answer", id, error}`.
 *   `showNotice` and `withdrawNotice` have no `id` and get no answer.
 * - `{type:"link", id, link}`: answers `issueLink`.
 * - `{type:"unacknowledged", notice}`: nobody said that this finished Pickle's notice was shown.
 * - `{type:"stopped"}`: everything is saved and the Host is gone; the process ends.
 *
 * From the shell:
 * - `{type:"presenter", attached}`: it can (or can no longer) show notices and overlays.
 * - `{type:"visibleCards", cards}`, `{type:"dockShown", isShown}`: the whole of it, at every change.
 * - `{type:"notice", id, event}`: `shown`, `clicked`, or `dismissed`.
 * - `{type:"issueLink", id, page?}`: a link for another window. `page` is a file of the pages' folder with what it is about
 *   (`hub.html`, `review.html?sessionId=a`); without it the link opens the HUD's.
 * - `{type:"retryHost"}`, `{type:"stopOtherHost"}`: the user's answer to a failed Host.
 * - `{type:"shutdown"}`: as is the end of stdin, so nothing is left when the shell crashes.
 *
 * Exit codes: 0 after a shutdown, 1 when it could not start (the reason is on stderr).
 *
 * Later packages: the native helper attaches to `ClientCore.nativeEvents`; a Host that outlives this process is another
 * `HostSupervision` in `launcher/`.
 */
import { errorMessage, type Log } from "./log";
import { readOptions, startProduct } from "./product";

const log: Log = (event, fields = {}) => {
  process.stderr.write(`${new Date().toISOString()} ${event}${Object.entries(fields).map(([key, value]) => (value === undefined ? "" : ` ${key}=${JSON.stringify(value)}`)).join("")}\n`);
};
// The shell may close the pipe of the log first.
process.stderr.on("error", () => {});

try {
  const product = await startProduct(readOptions(process.argv.slice(2), process.env), { input: process.stdin, output: process.stdout, environment: process.env, log });
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) process.on(signal, () => void product.stop());
  await product.stopped;
  // The last line has to leave before the process does.
  process.stdout.write("", () => process.exit(0));
} catch (error) {
  log("client-core did not start", { error: errorMessage(error) });
  process.exitCode = 1;
}
