/**
 * `picky chrome wait_for`: waits in Picky, not in the engine, for something to happen in one tab. The engine's own
 * wait_for is not in its CLI, and one engine call ends after 60 s, while a phone sign-in can take minutes. Picky asks
 * the engine again with read-only commands (every second at first, then less often, see WAIT_POLL_STEPS_MS): list_pages for the tab's address (or its absence), and
 * take_snapshot for its text. take_snapshot runs no page script and refuses at once while the tab shows a dialog,
 * printing it, so a dialog ends the wait instead of being answered (evaluate_script would accept it on its own).
 */

export interface WaitConditions {
  /** Any of these appears in the tab's text (its accessibility snapshot, frames included). */
  texts: string[];
  /** The tab's address contains this. */
  url?: string;
  /** The tab is gone. */
  closed: boolean;
  /** The tab shows an alert, confirm, or prompt. A dialog ends every wait; with this, it is what was waited for. */
  dialog: boolean;
  timeoutMs: number;
}

export const WAIT_MAX_TIMEOUT_MS = 15 * 60_000;
/**
 * The pause after each poll, in order; the last step repeats. Every engine call starts a Node process, so a wait of
 * minutes backs off after a quick start: a short wait still notices a change within a second or two.
 */
export const WAIT_POLL_STEPS_MS = [1_000, 1_000, 2_000, 3_000, 5_000];
/**
 * How often a wait asks whether Picky's own daemon still runs while every poll succeeds. When it is gone the engine
 * may answer by starting its own daemon, so a failed poll alone would not notice until the wait ended.
 */
export const WAIT_DAEMON_CHECK_MS = 30_000;
/** Each engine call of a poll: a tab that does not answer for this long is asked again on the next poll. */
const POLL_CALL_TIMEOUT_MS = 10_000;

const CONNECTION_STOPPED: WaitOutcome = {
  kind: "stopped",
  message: "Picky's Chrome connection stopped while waiting. Run list_pages, then wait_for again if it is still needed.",
};

export interface WaitEngine {
  run(args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }>;
  /** False once Picky's own daemon is gone. It costs an engine call, so a wait asks after an engine call failed and every WAIT_DAEMON_CHECK_MS. */
  pickyDaemonRunning(): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export type WaitOutcome =
  | { kind: "met"; message: string }
  | { kind: "stopped"; message: string };

export interface OpenDialog { type: string; message: string }

/**
 * The dialog an engine answer reports (McpResponse.js): `# Open dialog`, then `<type>: <message>.` (a prompt adds its
 * default value), then `Call handle_dialog ...`. The message may span lines.
 */
export function openDialogIn(output: string): OpenDialog | undefined {
  const lines = output.split("\n");
  const at = lines.findIndex((line) => /^# Open dialog\b/.test(line));
  if (at < 0) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (/^Call \S+ to handle it/.test(line)) break;
    body.push(line);
  }
  const text = body.join("\n");
  const match = /^(\w+): ([\s\S]*?)\.?$/.exec(text);
  return match ? { type: match[1] ?? "dialog", message: match[2] ?? "" } : { type: "dialog", message: text };
}

interface Tab { id: string; url: string }

function tabsIn(output: string): Tab[] | undefined {
  try {
    const pages = (JSON.parse(output) as { pages?: unknown }).pages;
    if (!Array.isArray(pages)) return undefined;
    return pages.flatMap((page: unknown) => {
      if (typeof page !== "object" || page === null) return [];
      const { id, url } = page as { id?: unknown; url?: unknown };
      return typeof id === "number" || typeof id === "string" ? [{ id: String(id), url: typeof url === "string" ? url : "" }] : [];
    });
  } catch {
    return undefined;
  }
}

function describe(conditions: WaitConditions): string {
  const parts = [
    ...conditions.texts.map((text) => `text "${text}"`),
    ...(conditions.url !== undefined ? [`an address containing "${conditions.url}"`] : []),
    ...(conditions.closed ? ["the tab to close"] : []),
    ...(conditions.dialog ? ["a dialog"] : []),
  ];
  return parts.join(" or ");
}

function dialogMessage(pageId: string, dialog: OpenDialog): string {
  return `Page ${pageId} shows a dialog (${dialog.type}: ${dialog.message}). Answer it with handle_dialog ${pageId} accept or dismiss; accept only what the user asked for.`;
}

/** One look at the tab. undefined: nothing yet. */
async function poll(pageId: string, conditions: WaitConditions, engine: WaitEngine, lastError: { text?: string }): Promise<WaitOutcome | undefined> {
  const listed = await engine.run(["list_pages", "--output-format", "json"], POLL_CALL_TIMEOUT_MS);
  const tabs = listed.code === 0 ? tabsIn(listed.stdout) : undefined;
  if (!tabs) {
    if (!(await engine.pickyDaemonRunning())) return CONNECTION_STOPPED;
    lastError.text = (listed.stderr || listed.stdout).trim().split("\n").pop() || "list_pages did not answer";
    return undefined;
  }
  const tab = tabs.find((candidate) => candidate.id === pageId);
  if (!tab) {
    return conditions.closed
      ? { kind: "met", message: `Page ${pageId} closed.` }
      : { kind: "stopped", message: `Page ${pageId} closed before ${describe(conditions)}.` };
  }
  if (conditions.url !== undefined && tab.url.includes(conditions.url)) {
    return { kind: "met", message: `Page ${pageId} is at ${tab.url}` };
  }
  const snapshot = await engine.run(["take_snapshot", pageId], POLL_CALL_TIMEOUT_MS);
  const dialog = openDialogIn(`${snapshot.stdout}\n${snapshot.stderr}`);
  if (dialog) return { kind: conditions.dialog ? "met" : "stopped", message: dialogMessage(pageId, dialog) };
  if (snapshot.code !== 0) {
    if (!(await engine.pickyDaemonRunning())) return CONNECTION_STOPPED;
    // A navigation in progress, for one: the next poll asks again.
    lastError.text = (snapshot.stderr || snapshot.stdout).trim().split("\n").pop() || "take_snapshot did not answer";
    return undefined;
  }
  const found = conditions.texts.find((text) => snapshot.stdout.includes(text));
  return found === undefined ? undefined : { kind: "met", message: `Found "${found}" on page ${pageId}. Take a snapshot to act on it.` };
}

/** Polls until a condition holds, a dialog opens, the tab closes, or the time is up. */
export async function waitForPage(pageId: string, conditions: WaitConditions, engine: WaitEngine): Promise<WaitOutcome> {
  const deadline = engine.now() + conditions.timeoutMs;
  const lastError: { text?: string } = {};
  let daemonCheckedAt = engine.now();
  for (let polled = 0; ; polled += 1) {
    if (engine.now() - daemonCheckedAt >= WAIT_DAEMON_CHECK_MS) {
      daemonCheckedAt = engine.now();
      if (!(await engine.pickyDaemonRunning())) return CONNECTION_STOPPED;
    }
    const outcome = await poll(pageId, conditions, engine, lastError);
    if (outcome) return outcome;
    const left = deadline - engine.now();
    if (left <= 0) {
      return {
        kind: "stopped",
        message: `Waited ${Math.round(conditions.timeoutMs / 1000)} s on page ${pageId} for ${describe(conditions)}; it did not happen.`
          + (lastError.text ? ` Last engine error: ${lastError.text}` : ""),
      };
    }
    const step = WAIT_POLL_STEPS_MS[Math.min(polled, WAIT_POLL_STEPS_MS.length - 1)] as number;
    await engine.sleep(Math.min(step, left));
  }
}

export class WaitUsageError extends Error {}

const WAIT_USAGE = "wait_for <pageId> [--text <text>]... [--url <part of the address>] [--closed] [--dialog] --timeout <ms>";

/** Reads the flags after the page id into `conditions`, and returns the --timeout as given. */
function readWaitFlags(rest: string[], conditions: WaitConditions): string | undefined {
  let timeout: string | undefined;
  for (let at = 0; at < rest.length; at += 1) {
    const arg = rest[at] ?? "";
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg : arg.slice(0, eq);
    const takeValue = (): string => {
      const value = eq < 0 ? rest[++at] : arg.slice(eq + 1);
      if (value === undefined || value === "") throw new WaitUsageError(`${name} needs a value: ${WAIT_USAGE}`);
      return value;
    };
    if (name === "--text") conditions.texts.push(takeValue());
    else if (name === "--url") conditions.url = takeValue();
    else if (name === "--timeout") timeout = takeValue();
    else if (name === "--closed" && eq < 0) conditions.closed = true;
    else if (name === "--dialog" && eq < 0) conditions.dialog = true;
    else throw new WaitUsageError(`wait_for does not take ${arg}: ${WAIT_USAGE}`);
  }
  return timeout;
}

/** `wait_for <pageId> [--text <text>]... [--url <text>] [--closed] [--dialog] --timeout <ms>`. */
export function parseWaitArgs(args: string[]): { pageId: string; conditions: WaitConditions } {
  const [pageId, ...rest] = args;
  if (pageId === undefined || !/^\d+$/.test(pageId)) throw new WaitUsageError(`wait_for needs a page id first: ${WAIT_USAGE}`);
  const conditions: WaitConditions = { texts: [], closed: false, dialog: false, timeoutMs: 0 };
  const timeout = readWaitFlags(rest, conditions);
  if (!conditions.texts.length && conditions.url === undefined && !conditions.closed && !conditions.dialog) {
    throw new WaitUsageError(`wait_for needs something to wait for: ${WAIT_USAGE}`);
  }
  if (timeout === undefined) throw new WaitUsageError(`wait_for needs --timeout in milliseconds, at most ${WAIT_MAX_TIMEOUT_MS}: ${WAIT_USAGE}`);
  const timeoutMs = Number(timeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > WAIT_MAX_TIMEOUT_MS) {
    throw new WaitUsageError(`wait_for --timeout is in milliseconds, from 1000 to ${WAIT_MAX_TIMEOUT_MS}.`);
  }
  conditions.timeoutMs = timeoutMs;
  return { pageId, conditions };
}

export const WAIT_HELP = `picky chrome wait_for <pageId> [--text <text>]... [--url <text>] [--closed] [--dialog] --timeout <ms>

Waits, checking every second at first and then every few seconds (at most 5), until one of these happens in tab <pageId>:
  --text <text>   the text appears in the page (repeat for several; any one is enough)
  --url <text>    the tab's address contains the text
  --closed        the tab closes
  --dialog        the tab shows an alert, confirm, or prompt
A dialog always ends the wait (exit 1 unless --dialog was asked for), and so does the tab closing.
--timeout is required, in milliseconds, up to ${WAIT_MAX_TIMEOUT_MS}. Exit 0 when a condition held, 1 when it did not.
Give bash a timeout longer than --timeout.
`;
