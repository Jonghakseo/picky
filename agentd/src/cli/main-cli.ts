import type { Command } from "commander";
import { PickyCliIdentitySchema, type EventEnvelope, type PickyMainAgentMessage } from "../protocol.js";
import { formatAlarmTime } from "./alarm-time.js";
import { readOptionalCliCallerContext } from "./caller-context.js";
import { printResult, type CliDeps } from "./cli-deps.js";
import { findPickle } from "./pickle-lookup.js";

/** `picky main-log`, `picky stop`, `picky main-new`, and `picky open`: the main conversation and the app's own surface. */

/** The daemon waits up to 20 s for the app's answer. */
const APP_CONTROL_TIMEOUT_MS = 30_000;
const MAIN_LOG_DEFAULT = 20;
const MAIN_LOG_MAX = 200;
const OPEN_TARGET_MAX_CHARS = 2_000;

export const HUB_PAGES = ["conversation", "inbox", "meetings", "dashboard", "quickstart", "guides", "statistics", "plugins", "integrations", "vault", "memory", "calendar", "remote", "settings"] as const;
export const SETTINGS_SECTIONS = ["general", "accounts", "mainAgent", "voice", "shortcuts", "overlayAndNotifications", "pickle", "notification", "tools"] as const;

type AppControlResult = Extract<EventEnvelope, { type: "appControlResult" }>;

export class OpenTargetError extends Error {}

/** What `picky open` was given: a `picky://` link to send, or a Pickle to find first. */
export type OpenTarget = { kind: "link"; link: string } | { kind: "pickle"; reference: string };

const SINGLE_WORD = /^[A-Za-z][A-Za-z0-9_-]*$/;
const LINK_PREFIXES = ["meeting", "inbox", "settings", "hub"] as const;

/**
 * Turns what the user typed into the `picky://` link the app is sent; the app decides whether it knows it. Nothing: the Hub. A
 * `picky://` link: as is. `pickle/<pickle>`: that Pickle, after it is found by id, `latest`, or title. `meeting/<id>` (with
 * `?t=mm:ss`), `inbox/<id>`, `settings/<section>`, `hub/<page>`: `picky://` and what was typed, the id percent-encoded. Any other
 * single word: a Hub page.
 */
export function normalizeOpenTarget(raw: string | undefined): OpenTarget {
  if (raw === undefined || raw.trim() === "") return { kind: "link", link: "picky://hub" };
  const text = raw.trim();
  if (text.length > OPEN_TARGET_MAX_CHARS) throw new OpenTargetError(`The target is longer than ${OPEN_TARGET_MAX_CHARS} characters`);
  if (/^picky:\/\//i.test(text)) {
    if (/\s/.test(text)) throw new OpenTargetError("A picky:// link cannot contain spaces");
    return { kind: "link", link: text };
  }
  const prefixed = prefixedTarget(text);
  if (prefixed) return prefixed;
  if (SINGLE_WORD.test(text)) return { kind: "link", link: `picky://hub/${text}` };
  throw new OpenTargetError(`"${text}" is not something picky open knows. See picky open --help`);
}

/** `pickle/<pickle>`, or `meeting/`, `inbox/`, `settings/`, `hub/` and one id. Undefined when `text` has no such prefix. */
function prefixedTarget(text: string): OpenTarget | undefined {
  const slash = text.indexOf("/");
  if (slash <= 0) return undefined;
  const prefix = text.slice(0, slash).toLowerCase();
  const rest = text.slice(slash + 1);
  // A Pickle is found by its title too, and a title may have spaces.
  if (prefix === "pickle" && rest.trim()) return { kind: "pickle", reference: rest.trim() };
  if (!(LINK_PREFIXES as readonly string[]).includes(prefix) || !rest || /\s/.test(rest)) return undefined;
  const question = rest.indexOf("?");
  const id = question === -1 ? rest : rest.slice(0, question);
  const query = question === -1 ? "" : rest.slice(question);
  if (!id || id.includes("/")) throw new OpenTargetError(`"${text}" names no single ${prefix}`);
  if (query && !(prefix === "meeting" && /^\?t=\d{1,3}:\d{2}$/.test(query))) throw new OpenTargetError(`"${query}" is not understood; only a meeting takes ?t=mm:ss`);
  return { kind: "link", link: `picky://${prefix}/${encodeURIComponent(decodeURIComponentSafe(id))}${query}` };
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function matchAppControlResult(event: EventEnvelope, commandId: string): AppControlResult | null {
  return event.type === "appControlResult" && event.commandId === commandId ? event : null;
}

async function runAppControl(deps: CliDeps, action: "open" | "stopMain" | "newMainConversation", target?: string): Promise<AppControlResult> {
  return await deps.send({ type: "runAppControl", action, ...(target !== undefined ? { target } : {}) }, matchAppControlResult, { timeoutMs: APP_CONTROL_TIMEOUT_MS });
}

/**
 * A request that began on the phone must not change what the Mac shows. Inside a Picky session, ask the daemon whether the current
 * turn is remote, and refuse when it is or when it cannot say. A context this process cannot read (one a nested agent inherited)
 * counts as no context.
 */
async function refuseRemoteCaller(deps: CliDeps): Promise<void> {
  let callerContext;
  try {
    callerContext = readOptionalCliCallerContext(deps.env);
  } catch {
    return;
  }
  if (!callerContext) return;
  let remote: boolean;
  try {
    const event = await deps.send({ type: "whoami", callerContext }, (candidate, commandId) => (candidate.type === "cliIdentity" && candidate.commandId === commandId ? candidate : null), { timeoutMs: 12_000 });
    remote = PickyCliIdentitySchema.parse(event.identity).remote === true;
  } catch (error) {
    deps.fail(`Could not confirm that this request began on the Mac, so nothing was opened: ${(error as Error).message}`, 1);
  }
  if (remote) deps.fail("This request began on the phone, so it does not change what the Mac shows. Nothing was opened.", 1);
}

function mainLogLine(message: PickyMainAgentMessage, name: string, now: Date): string {
  return `[${formatAlarmTime(message.createdAt, now)}] ${message.role === "user" ? "you" : name}: ${message.text}`;
}

export function parseMainLogLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return MAIN_LOG_DEFAULT;
  if (!/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw.trim());
  return value >= 1 ? Math.min(value, MAIN_LOG_MAX) : undefined;
}

export function registerMainCommands(program: Command, deps: CliDeps): void {
  program
    .command("main-log")
    .description("Print the end of the main conversation with Picky.")
    .option("--limit <count>", "How many messages, from the end (default 20, at most 200)")
    .option("--json", "Emit { schemaVersion: 1, messages } to stdout")
    .addHelpText("after", `
Output: one message per entry, "[time] you: ..." or "[time] <main agent's name>: ...".
`)
    .action(async (options: { limit?: string; json?: boolean }) => {
      await deps.run(async () => {
        if (deps.isMainAgent()) deps.fail("main-log cannot be called from the Picky main agent; use your conversation_history tool", 64);
        const limit = parseMainLogLimit(options.limit);
        if (limit === undefined) deps.fail("--limit must be a whole number from 1 to 200", 64);
        const [snapshot, status] = await Promise.all([
          deps.send({ type: "listMainMessages" }, (event) => (event.type === "mainMessagesSnapshot" ? event : null), { timeoutMs: 30_000 }),
          deps.send({ type: "getMainAgentStatus" }, (event, commandId) => (event.type === "mainAgentStatus" && event.commandId === commandId ? event : null)).catch(() => undefined),
        ]);
        const messages = snapshot.messages.slice(-limit);
        const now = deps.now();
        const name = status?.name.trim() || "picky";
        printResult(deps, options.json, { messages }, messages.length > 0 ? messages.map((message) => mainLogLine(message, name, now)) : "(no messages)");
      });
    });

  program
    .command("stop")
    .description("Stop the main agent's reply in progress, the same as the Stop control. With the app running it also stops Picky's speech and a hand-off still in flight. It does not stop Pickles: use picky pickle-abort.")
    .option("--json", "Emit { schemaVersion: 1, action, handledBy } to stdout")
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        if (deps.isMainAgent()) deps.fail("stop cannot be called from the Picky main agent", 64);
        const result = await runAppControl(deps, "stopMain");
        printResult(deps, options.json, { action: result.action, handledBy: result.handledBy }, result.handledBy === "daemon"
          ? "Stopped the main agent (Picky.app was not connected, so the daemon stopped it)"
          : "Stopped the main agent");
      });
    });

  program
    .command("main-new")
    .description("Start a new main conversation, the same as New conversation in Hub. The old one stays searchable by the main agent.")
    .option("--json", "Emit { schemaVersion: 1, action, handledBy } to stdout")
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        if (deps.isMainAgent()) deps.fail("main-new cannot be called from the Picky main agent", 64);
        const result = await runAppControl(deps, "newMainConversation");
        printResult(deps, options.json, { action: result.action, handledBy: result.handledBy }, result.handledBy === "daemon"
          ? "Started a new main conversation (Picky.app was not connected, so the daemon started it)"
          : "Started a new main conversation");
      });
    });

  program
    .command("open [target]")
    .description("Show a Picky window: the Hub, one of its pages, a settings section, a Pickle, a meeting, or an inbox item.")
    .option("--json", "Emit { schemaVersion: 1, action, target, handledBy } to stdout")
    .addHelpText("after", `
Targets:
  (nothing)               the Hub
  <page>                  a Hub page: ${HUB_PAGES.join(", ")}
  hub/<page>              the same
  settings/<section>      a settings section: ${SETTINGS_SECTIONS.join(", ")}
  pickle/<pickle>         a Pickle, by session id, latest, or title
  meeting/<id>[?t=mm:ss]  a meeting, at a time of its recording
  inbox/<id>              an inbox item
  picky://...             a Picky link, as is
Picky.app must be running. A request that began on the phone does not change what the Mac shows.

Examples:
  $ picky open meetings
  $ picky open settings/voice
  $ picky open pickle/latest
  $ picky open "meeting/m_7f2?t=12:30"
`)
    .action(async (raw: string | undefined, options: { json?: boolean }) => {
      await deps.run(async () => {
        let target: OpenTarget;
        try {
          target = normalizeOpenTarget(raw);
        } catch (error) {
          if (error instanceof OpenTargetError) deps.fail(error.message, 64);
          throw error;
        }
        await refuseRemoteCaller(deps);
        const link = target.kind === "link" ? target.link : `picky://pickle/${encodeURIComponent((await findPickle(deps, target.reference)).id)}`;
        const result = await runAppControl(deps, "open", link);
        printResult(deps, options.json, { action: result.action, target: link, handledBy: result.handledBy }, `Opened ${link}`);
      });
    });
}
