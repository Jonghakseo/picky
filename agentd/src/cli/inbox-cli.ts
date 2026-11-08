import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import type { z } from "zod";
import { readOptionalCliCallerContext } from "./caller-context.js";
import { readFeedbackStdin } from "./feedback-cli.js";
import { InboxCommandResultEventSchema } from "../host/inbox-protocol.js";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";
import type { InboxItem, InboxItemState, InboxItemSummary } from "../domain/inbox.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";

/** `picky reminder-*`: the input mistakes the CLI reports with exit code 64 before anything is sent. */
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
 * The `addReminder` command for `picky reminder-add`. A caller inside a Picky session sends its caller context, so the Host names that
 * session as the source once the session's daemon vouches for it; `--source` is only a name for an external caller.
 */
export function buildInboxAddCommand(
  title: string,
  options: InboxAddOptions,
  context: { cwd: string; now: Date; callerContext?: PickyCliCallerContext },
): { type: "addReminder"; [key: string]: unknown } {
  if (options.at !== undefined && options.in !== undefined) throw new InboxCliInputError("Pass --at or --in, not both");
  const deliverAt = inboxTime(options, context.now);
  return {
    type: "addReminder",
    title,
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(deliverAt ? { deliverAt: deliverAt.toISOString() } : {}),
    ...(options.attach?.length ? { attachments: options.attach.map((file) => path.resolve(context.cwd, file)) } : {}),
    ...(options.key?.trim() ? { key: options.key.trim() } : {}),
    ...(options.source?.trim() && !context.callerContext ? { sourceLabel: options.source.trim() } : {}),
    ...(context.callerContext ? { callerContext: context.callerContext } : {}),
  };
}

/** `--at`/`--in` in the alarm commands' formats. Neither: undefined (due now). */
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

/** A reminder id, or the `picky://reminder/<id>` link the app copies (`picky://inbox/<id>` in links from before 2026-11). */
export function inboxItemIdArgument(value: string): string {
  const trimmed = value.trim();
  const link = /^picky:\/\/(?:reminder|inbox)\/([^/?#\s]+)/.exec(trimmed);
  return link ? decodeURIComponent(link[1]!) : trimmed;
}

export function inboxStateOption(options: { scheduled?: boolean; new?: boolean; pending?: boolean; done?: boolean }): InboxItemState | undefined {
  const chosen = (["scheduled", "new", "pending", "done"] as const).filter((state) => options[state]);
  if (chosen.length > 1) throw new InboxCliInputError("Pass at most one of --scheduled, --new, --pending, --done");
  return chosen[0];
}

export function inboxLink(item: { id: string }): string {
  return `picky://reminder/${item.id}`;
}

export function describeInboxItem(item: InboxItemSummary): string {
  const time = item.state === "scheduled" && item.deliverAt ? `due ${formatAlarmTime(item.deliverAt)}` : formatAlarmTime(item.deliveredAt ?? item.createdAt);
  const source = item.source.label ? `${item.source.kind}:${item.source.label}` : item.source.kind;
  return `${item.id}  ${item.state}  ${time}  [${source}] ${item.title}`;
}

export function inboxAddedLine(item: InboxItem, replaced: boolean): string {
  const verb = replaced ? "Scheduled reminder replaced" : "Reminder added";
  const when = item.state === "scheduled" && item.deliverAt ? `, due ${formatAlarmTime(item.deliverAt)}` : "";
  return `${verb}${when} (${item.id}, ${inboxLink(item)})`;
}

export function formatInboxItem(item: InboxItem): string {
  const lines = [describeInboxItem(item), ""];
  if (item.body) lines.push(item.body, "");
  for (const file of item.attachments) lines.push(`attachment: ${file.path} (${file.size} bytes)`);
  return lines.join("\n").trimEnd();
}

type InboxCommandResult = z.infer<typeof InboxCommandResultEventSchema>;

/** The Host answers reminder commands itself, so the answer is a Host event, read through the Host's schema. */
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
 * `picky reminder-*` (docs/inbox-plan.md 4.1). The Host answers them itself, from `picky.db`. Reminders were called the inbox until
 * 2026-11: every command still answers to its `inbox-*` name, left out of the help, so scripts and scheduled jobs written before keep
 * working.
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
  /** Registers `reminder-<name>` and its hidden `inbox-<name>` alias with the same arguments, options, and action. */
  const define = (name: string, configure: (command: Command) => void): void => {
    configure(program.command(`reminder-${name}`));
    configure(program.command(`inbox-${name}`, { hidden: true }));
  };

  define("add <title>", (command) => command
    .description("Leave a reminder for the user, now or at a scheduled time. Inside a Picky session the reminder names that session as its source.")
    .option("--body <text>", "Markdown body. Pass - to read it from standard input")
    .option("--body-file <path>", "Read the markdown body from a file")
    .option("--at <time>", 'Due at HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
    .option("--in <duration>", "Due after a duration, such as 30m, 2h, or 1h30m")
    .option("--attach <path...>", "Files to keep with the reminder (Picky stores its own copies)")
    .option("--key <key>", "Topic name: reminders with the same key are shown together. Replaces the reminder with this key that has not come due yet; once it came due, adds a new one")
    .option("--source <label>", "Name shown as the source when run outside a Picky session, such as nightly-build")
    .option("--json", "Emit { schemaVersion: 1, item, replaced } to stdout")
    .addHelpText("after", `
Without --at or --in the reminder shows up now. Use reminders for what the
user asked to be told later, not for progress or plain completion notices.
For one short line that only rings at a time, use picky alarm-add.

Examples:
  $ picky reminder-add "PR #812 follow-ups after the release" --at "2026-11-04 15:30" --body - < follow-ups.md
  $ picky reminder-add "Weekly dependency report" --key weekly-deps --source weekly-deps --body-file report.md --attach report.csv
`)
    .action(async (title: string, options: InboxAddOptions & { bodyFile?: string; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        if (options.body !== undefined && options.bodyFile !== undefined) fail("Pass --body or --body-file, not both", 64);
        const body = options.bodyFile !== undefined ? await readFile(options.bodyFile, "utf8") : options.body === "-" ? await readFeedbackStdin() : options.body;
        const callerContext = readOptionalCliCallerContext(process.env);
        const command = inboxInput(() => buildInboxAddCommand(title, { ...options, ...(body !== undefined ? { body } : {}) }, { cwd: process.cwd(), now: new Date(), ...(callerContext ? { callerContext } : {}) }));
        const result = await sendInboxCommand(command);
        printInbox(options.json, { item: result.item, replaced: result.replaced === true }, inboxAddedLine(result.item!, result.replaced === true));
      });
    }));

  define("list", (command) => command
    .description("List reminders: scheduled ones by due time first, then the rest newest first.")
    .option("--scheduled", "Only reminders that have not come due yet")
    .option("--new", "Only reminders that came due and were not opened yet")
    .option("--pending", "Only opened reminders not handled yet")
    .option("--done", "Only handled reminders")
    .option("--json", "Emit { schemaVersion: 1, items } to stdout")
    .action(async (options: { scheduled?: boolean; new?: boolean; pending?: boolean; done?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const state = inboxInput(() => inboxStateOption(options));
        const result = await sendInboxCommand({ type: "listReminders", ...(state ? { state } : {}) });
        const items = result.items ?? [];
        printInbox(options.json, { items }, items.length === 0 ? "(no reminders)" : items.map(describeInboxItem).join("\n"));
      });
    }));

  define("read <item>", (command) => command
    .description("Print one reminder in full. <item> is its id or a picky://reminder/<id> link. Reading does not mark it opened.")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const result = await sendInboxCommand({ type: "getReminder", itemId: inboxItemIdArgument(item) });
        printInbox(options.json, { item: result.item }, formatInboxItem(result.item!));
      });
    }));

  define("done <item>", (command) => command
    .description("Mark a reminder handled, or with --undo put it back among the remaining ones.")
    .option("--undo", "Put a handled reminder back")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { undo?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const result = await sendInboxCommand({ type: "setReminderDone", itemId: inboxItemIdArgument(item), done: options.undo !== true });
        printInbox(options.json, { item: result.item }, `${options.undo ? "Reminder back to remaining" : "Reminder handled"} (${result.item!.id})`);
      });
    }));

  define("reschedule <item>", (command) => command
    .description("Change when a reminder comes due. One that came due goes back to the schedule; --now brings a scheduled one in at once.")
    .option("--at <time>", 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
    .option("--in <duration>", "From now, such as 30m, 2h, or 1h30m")
    .option("--now", "Bring a scheduled reminder in now")
    .option("--json", "Emit { schemaVersion: 1, item } to stdout")
    .action(async (item: string, options: { at?: string; in?: string; now?: boolean; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const given = [options.at !== undefined, options.in !== undefined, options.now === true].filter(Boolean).length;
        if (given !== 1) fail("Pass exactly one of --at, --in, or --now", 64);
        const deliverAt = options.now ? undefined : inboxInput(() => inboxTime(options, new Date()));
        const result = await sendInboxCommand({ type: "rescheduleReminder", itemId: inboxItemIdArgument(item), ...(options.now ? { now: true } : { deliverAt: deliverAt!.toISOString() }) });
        printInbox(options.json, { item: result.item }, inboxAddedLine(result.item!, false).replace("Reminder added", "Reminder rescheduled"));
      });
    }));

  define("remove <item>", (command) => command
    .description("Delete a reminder and its stored files.")
    .action(async (item: string) => {
      await runWithErrorHandling(async () => {
        const itemId = inboxItemIdArgument(item);
        await sendInboxCommand({ type: "removeReminder", itemId });
        process.stdout.write(`Reminder removed (${itemId})\n`);
      });
    }));
}
