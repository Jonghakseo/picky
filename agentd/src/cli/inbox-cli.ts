import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import type { z } from "zod";
import { readOptionalCliCallerContext } from "./caller-context.js";
import { readStdinText } from "./text-input.js";
import { InboxCommandResultEventSchema } from "../host/inbox-protocol.js";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";
import type { InboxItem, InboxItemState, InboxItemSummary } from "../domain/inbox.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";
import { nativePathArgument, resolvePathArgument } from "../platform/path-argument.js";

/** `picky inbox-*`: the input mistakes the CLI reports with exit code 64 before anything is sent. */
export class InboxCliInputError extends Error {}

export interface InboxAddOptions {
  body?: string;
  at?: string;
  in?: string;
  attach?: string[];
  key?: string;
  source?: string;
}

/**
 * The `addInboxItem` command for `picky inbox-add`. A caller inside a Picky session sends its caller context, so the Host names that
 * session as the source once the session's daemon vouches for it; `--source` is only a name for an external caller.
 */
export function buildInboxAddCommand(
  title: string,
  options: InboxAddOptions,
  context: { cwd: string; now: Date; callerContext?: PickyCliCallerContext },
): { type: "addInboxItem"; [key: string]: unknown } {
  if (options.at !== undefined && options.in !== undefined) throw new InboxCliInputError("Pass --at or --in, not both");
  const deliverAt = inboxTime(options, context.now);
  return {
    type: "addInboxItem",
    title,
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(deliverAt ? { deliverAt: deliverAt.toISOString() } : {}),
    ...(options.attach?.length ? { attachments: options.attach.map((file) => resolvePathArgument(context.cwd, file)) } : {}),
    ...(options.key?.trim() ? { key: options.key.trim() } : {}),
    ...(options.source?.trim() && !context.callerContext ? { sourceLabel: options.source.trim() } : {}),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

/** `--at`/`--in` in the alarm commands' formats. Neither: undefined (arrive now). */
export function inboxTime(options: { at?: string; in?: string }, now: Date): Date | undefined {
  try {
    if (options.at !== undefined) return parseAlarmAt(options.at, now);
    if (options.in !== undefined) return new Date(now.getTime() + parseAlarmDuration(options.in));
    return undefined;
  } catch (error) {
    if (error instanceof AlarmTimeError) throw new InboxCliInputError(error.message);
    throw error;
  }
}

/** An item id, or the `picky://inbox/<id>` link the app copies (`picky://reminder/<id>` in links 0.20.7 and 0.20.8-beta.1 copied). */
export function inboxItemIdArgument(value: string): string {
  const trimmed = value.trim();
  const link = /^picky:\/\/(?:inbox|reminder)\/([^/?#\s]+)/.exec(trimmed);
  return link ? decodeURIComponent(link[1]!) : trimmed;
}

export function inboxStateOption(options: { scheduled?: boolean; new?: boolean; pending?: boolean; done?: boolean }): InboxItemState | undefined {
  const chosen = (["scheduled", "new", "pending", "done"] as const).filter((state) => options[state]);
  if (chosen.length > 1) throw new InboxCliInputError("Pass at most one of --scheduled, --new, --pending, --done");
  return chosen[0];
}

export function inboxLink(item: { id: string }): string {
  return `picky://inbox/${item.id}`;
}

export function describeInboxItem(item: InboxItemSummary): string {
  const time = item.state === "scheduled" && item.deliverAt ? `arrives ${formatAlarmTime(item.deliverAt)}` : formatAlarmTime(item.deliveredAt ?? item.createdAt);
  const source = item.source.label ? `${item.source.kind}:${item.source.label}` : item.source.kind;
  return `${item.id}  ${item.state}  ${time}  [${source}] ${item.title}`;
}

export function inboxAddedLine(item: InboxItem, replaced: boolean): string {
  const verb = replaced ? "Scheduled inbox item replaced" : "Inbox item added";
  const when = item.state === "scheduled" && item.deliverAt ? `, arrives ${formatAlarmTime(item.deliverAt)}` : "";
  return `${verb}${when} (${item.id}, ${inboxLink(item)})`;
}

export function formatInboxItem(item: InboxItem): string {
  const lines = [describeInboxItem(item), ""];
  if (item.body) lines.push(item.body, "");
  for (const file of item.attachments) lines.push(`attachment: ${file.path} (${file.size} bytes)`);
  return lines.join("\n").trimEnd();
}

type InboxCommandResult = z.infer<typeof InboxCommandResultEventSchema>;

/** The Host answers inbox commands itself, so the answer is a Host event, read through the Host's schema. */
function matchInboxCommandResult(event: unknown, commandId: string): InboxCommandResult | null {
  const parsed = InboxCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

function printInbox(json: boolean | undefined, value: object, line: string): void {
  process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n` : `${line}\n`);
}

export interface InboxCliDeps {
  /** Sends one command through the Host's session endpoint and resolves with the event `matchEvent` accepts. */
  send<T>(command: { type: string; [key: string]: unknown }, matchEvent: (event: unknown, commandId: string) => T | null): Promise<T>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

/**
 * `picky inbox-*` (docs/inbox-plan.md 4.1). The Host answers them itself, from `picky.db`. Every command also answers to a hidden
 * `reminder-*` name (see `define`).
 */
export function registerInboxCommands(program: Command, deps: InboxCliDeps): void {
  const runWithErrorHandling = deps.run;
  const fail = deps.fail;
  const sendInboxCommand = (command: { type: string; [key: string]: unknown }): Promise<InboxCommandResult> => deps.send(command, matchInboxCommandResult);
  const inboxInput = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error instanceof InboxCliInputError) fail(error.message, 64);
      throw error;
    }
  };

  /**
   * Registers `inbox-<name>` and a hidden `reminder-<name>` alias with the same arguments, options, and action. The inbox was called
   * reminders in 0.20.7 and 0.20.8-beta.1, and scripts or scheduled jobs written then may call `picky reminder-*`.
   */
  const define = (name: string, configure: (command: Command) => void): void => {
    configure(program.command(`inbox-${name}`));
    configure(program.command(`reminder-${name}`, { hidden: true }));
  };

  define("add <title>", (command) => command
    .description("Leave an item in the user's Picky inbox, now or at a scheduled time, such as a script's or scheduled job's result once its condition is met. Inside a Picky session the item names that session as its source.")
    .option("--body <text>", "Markdown body. Pass - to read it from standard input")
    .option("--body-file <path>", "Read the markdown body from a file")
    .option("--at <time>", 'Arrive at HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
    .option("--in <duration>", "Arrive after a duration, such as 30m, 2h, or 1h30m")
    .option("--attach <path...>", "Files to keep with the item (the inbox stores its own copies)")
    .option("--key <key>", "Topic name: items with the same key are shown together. Replaces the item with this key that has not arrived yet; once it arrived, adds a new one")
    .option("--source <label>", "Name shown as the source when run outside a Picky session, such as nightly-build")
    .option("--json", "Emit { schemaVersion: 1, item, replaced } to stdout")
    .addHelpText("after", `
Without --at or --in the item arrives now. Use the inbox for what the user
or a job they set up wants delivered, such as a result or a follow-up, not
for progress or plain completion notices. For one short line that only
rings at a time, use picky alarm-add.

Examples:
  $ picky inbox-add "PR #812 follow-ups after the release" --at "2026-11-04 15:30" --body - < follow-ups.md
  $ picky inbox-add "Weekly dependency report" --key weekly-deps --source weekly-deps --body-file report.md --attach report.csv
`)
    .action(async (title: string, options: InboxAddOptions & { bodyFile?: string; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        if (options.body !== undefined && options.bodyFile !== undefined) fail("Pass --body or --body-file, not both", 64);
        const body = options.bodyFile !== undefined ? await readFile(nativePathArgument(options.bodyFile), "utf8") : options.body === "-" ? await readStdinText() : options.body;
        const callerContext = readOptionalCliCallerContext(process.env);
        const command = inboxInput(() => buildInboxAddCommand(title, { ...options, ...(body !== undefined ? { body } : {}) }, { cwd: process.cwd(), now: new Date(), ...(callerContext ? { callerContext } : {}) }));
        const result = await sendInboxCommand(command);
        printInbox(options.json, { item: result.item, replaced: result.replaced === true }, inboxAddedLine(result.item!, result.replaced === true));
      });
    }));

  define("list", (command) => command
    .description("List inbox items: scheduled ones by arrival time first, then the rest newest first.")
    .option("--scheduled", "Only items that have not arrived yet")
    .option("--new", "Only arrived items not opened yet")
    .option("--pending", "Only opened items not handled yet")
    .option("--done", "Only handled items")
    .option("--json", "Emit { schemaVersion: 1, items } to stdout")
    .action(async (options: { scheduled?: boolean; new?: boolean; pending?: boolean; done?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const state = inboxInput(() => inboxStateOption(options));
        const result = await sendInboxCommand({ type: "listInboxItems", ...(state ? { state } : {}) });
        const items = result.items ?? [];
        printInbox(options.json, { items }, items.length === 0 ? "(no inbox items)" : items.map(describeInboxItem).join("\n"));
      });
    }));

  define("read <item>", (command) => command
    .description("Print one inbox item in full. <item> is its id or a picky://inbox/<id> link. Reading does not mark it opened.")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const result = await sendInboxCommand({ type: "getInboxItem", itemId: inboxItemIdArgument(item) });
        printInbox(options.json, { item: result.item }, formatInboxItem(result.item!));
      });
    }));

  define("done <item>", (command) => command
    .description("Mark an inbox item handled, or with --undo put it back among the remaining ones.")
    .option("--undo", "Put a handled item back")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { undo?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const result = await sendInboxCommand({ type: "setInboxItemDone", itemId: inboxItemIdArgument(item), done: options.undo !== true });
        printInbox(options.json, { item: result.item }, `${options.undo ? "Inbox item back to remaining" : "Inbox item handled"} (${result.item!.id})`);
      });
    }));

  define("reschedule <item>", (command) => command
    .description("Change when an inbox item arrives. A delivered item goes back to the schedule; --now brings a scheduled one in at once.")
    .option("--at <time>", 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
    .option("--in <duration>", "From now, such as 30m, 2h, or 1h30m")
    .option("--now", "Deliver a scheduled item now")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { at?: string; in?: string; now?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const given = [options.at !== undefined, options.in !== undefined, options.now === true].filter(Boolean).length;
        if (given !== 1) fail("Pass exactly one of --at, --in, or --now", 64);
        const deliverAt = options.now ? undefined : inboxInput(() => inboxTime(options, new Date()));
        const result = await sendInboxCommand({ type: "rescheduleInboxItem", itemId: inboxItemIdArgument(item), ...(options.now ? { now: true } : { deliverAt: deliverAt!.toISOString() }) });
        printInbox(options.json, { item: result.item }, inboxAddedLine(result.item!, false).replace("Inbox item added", "Inbox item rescheduled"));
      });
    }));

  define("remove <item>", (command) => command
    .description("Delete an inbox item and its stored files.")
    .action(async (item: string) => {
      await runWithErrorHandling(async () => {
        const itemId = inboxItemIdArgument(item);
        await sendInboxCommand({ type: "removeInboxItem", itemId });
        process.stdout.write(`Inbox item removed (${itemId})\n`);
      });
    }));
}
