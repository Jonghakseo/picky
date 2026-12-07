import type { Command } from "commander";
import type { EventEnvelope, PickyAgentSession, PickyQueueItem } from "../protocol.js";
import { isFinalSessionStatus } from "../domain/session-status.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";
import { clip, matchAck, matchPickleSessionUpdated, oneLine, printResult, type CliDeps } from "./cli-deps.js";
import { findPickle } from "./pickle-lookup.js";
import { PickyCliServerError } from "./ws-client.js";
import { CliTextInputError, textFromArgumentOrStdin } from "./text-input.js";

/**
 * `picky pickle-steer`, `pickle-followup`, `pickle-abort`, `pickle-wait`, and `pickle-queue`: input to a Pickle that already
 * exists, waiting for it to finish, and what waits in its queue.
 */

/** A queue or schedule change acts on the Pickle's runtime, which may have to start first. */
const RUNTIME_ACTION_TIMEOUT_MS = 60_000;
/** The first answer of `pickle-followup --wait`: a sleeping Pickle's daemon has to start. */
const FOLLOW_UP_WAIT_ACK_TIMEOUT_MS = 60_000;
const QUEUE_TEXT_MAX_CHARS = 200;
const DELAYED_ACTION_MISSING = "Scheduled follow-ups need the delayed action plugin. Install it in Picky's Hub (Plugins > Extensions), then run this again.";

export interface PickleTerminalResult {
  id: string;
  status: PickyAgentSession["status"];
  reply: string;
}

export function terminalResult(session: PickyAgentSession): PickleTerminalResult {
  return { id: session.id, status: session.status, reply: session.finalAnswer ?? session.lastSummary ?? "" };
}

/** `<id>\t<status>`, then the final answer. Exits 1 after printing when the Pickle failed or was cancelled. */
export function printTerminalResult(deps: Pick<CliDeps, "write" | "fail">, result: PickleTerminalResult, json: boolean | undefined): void {
  printResult(deps, json, result, result.reply ? [`${result.id}\t${result.status}`, result.reply] : `${result.id}\t${result.status}`);
  if (result.status !== "completed") deps.fail(`Pickle ${result.id} ended ${result.status}`, 1);
}

/** Archived work may be stopped, but ordinary input must explicitly restore visibility first. */
export async function findSteerablePickle(deps: CliDeps, reference: string, action: "steer" | "follow-up" | "abort"): Promise<PickyAgentSession> {
  const target = await findPickle(deps, reference);
  if (target.archived === true && action !== "abort") {
    deps.fail(`Pickle session ${target.id} is archived; restore it from the Picky dock or with \`picky pickle-unarchive ${target.id}\` before sending a ${action}.`, 1);
  }
  return target;
}

/** A command the daemon carries out through the delayed action plugin, with one line for when the plugin is missing. */
async function sendDelayedActionCommand(deps: CliDeps, frame: { type: string; [key: string]: unknown }): Promise<void> {
  try {
    await deps.send(frame, matchAck, { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof PickyCliServerError && error.code === "delayedActionUnavailable") deps.fail(DELAYED_ACTION_MISSING, 1);
    throw error;
  }
}

async function sendPickleInput(deps: CliDeps, type: "steer" | "followUp", sessionId: string, text: string): Promise<void> {
  await deps.send({ type: "controlPickle", pickleAction: type, sessionId, text }, matchPickleSessionUpdated, { timeoutMs: 4_000 });
}

function cliInput<T>(deps: CliDeps, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof AlarmTimeError || error instanceof CliTextInputError) deps.fail(error.message, 64);
    throw error;
  }
}

async function readText(deps: CliDeps, argument: string | undefined, stdin: boolean | undefined): Promise<string> {
  try {
    return await textFromArgumentOrStdin(argument, stdin, deps.readStdin);
  } catch (error) {
    if (error instanceof CliTextInputError) deps.fail(error.message, 64);
    throw error;
  }
}

/** `--at`/`--in` of `pickle-followup`, in `alarm-add`'s grammar: the moment `--at` names, or the duration of `--in`. */
type FollowUpSchedule = { at: Date } | { inMs: number };

export function parseFollowUpSchedule(options: { at?: string; in?: string }, now: Date): FollowUpSchedule | undefined {
  if (options.at !== undefined && options.in !== undefined) throw new AlarmTimeError("Pass --at or --in, not both");
  if (options.at !== undefined) return { at: parseAlarmAt(options.at, now) };
  if (options.in !== undefined) return { inMs: parseAlarmDuration(options.in) };
  return undefined;
}

/** The delay from `now` to the schedule: `--at` keeps the moment it was read as, `--in` counts from `now`. */
export function scheduledDelayMs(schedule: FollowUpSchedule, at: string | undefined, now: Date): number {
  if ("inMs" in schedule) return schedule.inMs;
  const delayMs = schedule.at.getTime() - now.getTime();
  if (delayMs <= 0) throw new AlarmTimeError(`${at?.trim() ?? "That time"} has already passed`);
  return delayMs;
}

interface FollowUpOptions {
  context?: boolean;
  stdin?: boolean;
  wait?: boolean;
  at?: string;
  in?: string;
  json?: boolean;
}

interface QueueOptions {
  cancel?: string;
  sendNow?: string;
  clear?: boolean;
  json?: boolean;
}

export function registerPickleInputCommands(program: Command, deps: CliDeps): void {
  const run = deps.run;

  program
    .command("pickle-steer <pickle> [text]")
    .description("Steer an existing Pickle at its next steering point. <pickle> is a session id, latest, or a title.")
    .option("--stdin", "Read the text from standard input instead of the argument")
    .action(async (reference: string, argument: string | undefined, options: { stdin?: boolean }) => {
      await run(async () => {
        const text = await readText(deps, argument, options.stdin);
        const target = await findSteerablePickle(deps, reference, "steer");
        await sendPickleInput(deps, "steer", target.id, text);
        deps.write(`Steering sent to ${target.id}\n`);
      });
    });

  program
    .command("pickle-followup <pickle> [text]")
    .description("Append [text] as a follow-up turn to an existing Pickle session, now or at a set time. <pickle> is a session id, latest, or a title.")
    .option("--no-context", "Skip app-side context capture for the follow-up")
    .option("--stdin", "Read the text from standard input instead of the argument")
    .option("--wait", "Stay until the Pickle finishes the follow-up, then print its final answer (exit 1 when it failed or was cancelled)")
    .option("--at <time>", 'Send it at HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset, instead of now')
    .option("--in <duration>", "Send it after a duration, such as 10m, 1h, or 1h30m, instead of now")
    .option("--json", "With --wait: { schemaVersion: 1, id, status, reply }. With --at or --in: { schemaVersion: 1, id, dueAt }")
    .addHelpText("after", `
A scheduled follow-up is kept by the Pickle and shows in \`picky pickle-queue\`,
where it can be cancelled or sent at once. --at and --in need the delayed action
plugin (Hub > Plugins > Extensions). --wait cannot be combined with --at or --in.

Examples:
  $ picky pickle-followup pickle-abc "production 환경으로 다시"
  $ picky pickle-followup latest "Run the tests again" --wait
  $ picky pickle-followup "Release audit" "Check the new PRs" --at 09:30
  $ picky pickle-followup pickle-abc --stdin < notes.md
`)
    .action(async (reference: string, argument: string | undefined, options: FollowUpOptions) => {
      await run(async () => {
        if (options.wait && deps.isMainAgent()) deps.fail("pickle-followup --wait cannot be called from the Picky main agent; Picky reports the Pickle's completion to you", 64);
        if (options.wait && (options.at !== undefined || options.in !== undefined)) deps.fail("--wait cannot be combined with --at or --in", 64);
        // Read before anything else; the delay is counted just before sending, because the daemon counts it from then.
        const schedule = cliInput(deps, () => parseFollowUpSchedule(options, deps.now()));
        const text = await readText(deps, argument, options.stdin);
        const target = await findSteerablePickle(deps, reference, "follow-up");
        if (schedule) {
          const now = deps.now();
          const delayMs = cliInput(deps, () => scheduledDelayMs(schedule, options.at, now));
          await sendDelayedActionCommand(deps, { type: "scheduleMessage", sessionId: target.id, text, delayMs });
          const dueAt = new Date(now.getTime() + delayMs).toISOString();
          printResult(deps, options.json, { id: target.id, dueAt }, `Scheduled a follow-up for ${target.id} at ${formatAlarmTime(dueAt, now)}`);
          return;
        }
        if (!options.wait) {
          await sendPickleInput(deps, "followUp", target.id, text);
          deps.write(`Queued follow-up for ${target.id}\n`);
          return;
        }
        let finalSession: PickyAgentSession | undefined;
        const finalFrom = (session: PickyAgentSession): string | null => {
          if (session.id !== target.id || !isFinalSessionStatus(session.status)) return null;
          finalSession = session;
          return session.finalAnswer ?? session.lastSummary ?? "";
        };
        await deps.sendAndWaitForReply<Extract<EventEnvelope, { type: "pickleSessionUpdated" }>>(
          { type: "controlPickle", pickleAction: "followUp", sessionId: target.id, text },
          {
            matchAck: matchPickleSessionUpdated,
            // A follow-up that starts no turn (a `/name`) answers with the final status it already had.
            replyFromAck: (ack) => finalFrom(ack.session),
            afterAck: () => ({ type: "awaitPickleSessionTerminal", sessionId: target.id }),
            matchReply: (event) => (event.type === "pickleSessionUpdated" ? finalFrom(event.session) : null),
            ackTimeoutMs: FOLLOW_UP_WAIT_ACK_TIMEOUT_MS,
          },
        );
        printTerminalResult(deps, terminalResult(finalSession!), options.json);
      });
    });

  program
    .command("pickle-abort <pickle>")
    .description("Abort an in-flight Pickle session. <pickle> is a session id, latest, or a title.")
    .addHelpText("after", `
Examples:
  $ picky pickle-abort pickle-abc
`)
    .action(async (reference: string) => {
      await run(async () => {
        const target = await findSteerablePickle(deps, reference, "abort");
        await deps.send({ type: "controlPickle", pickleAction: "abort", sessionId: target.id }, matchPickleSessionUpdated, { timeoutMs: 4_000 });
        deps.write(`Abort requested for ${target.id}\n`);
      });
    });

  registerWaitAndQueueCommands(program, deps);
}

function registerWaitAndQueueCommands(program: Command, deps: CliDeps): void {
  const run = deps.run;

  program
    .command("pickle-wait <pickle>")
    .description("Wait until a Pickle is completed, failed, or cancelled, then print its final answer. <pickle> is a session id, latest, or a title.")
    .option("--timeout <duration>", "Give up after this long, such as 10m or 1h (exit 3). Default: wait as long as it takes")
    .option("--json", "Emit { schemaVersion: 1, id, status, reply } to stdout")
    .addHelpText("after", `
A Pickle that waits for an answer or is blocked has not finished: the wait goes
on until it completes, fails, or is cancelled. Answer it with \`picky pickle-answer\`.
A Pickle that already finished answers at once.

Output: "<id>\\t<status>", then the final answer.
Exit codes: 0 completed, 1 failed or cancelled, 3 --timeout passed.

Examples:
  $ picky pickle-wait pickle-abc
  $ picky pickle-wait latest --timeout 30m --json
`)
    .action(async (reference: string, options: { timeout?: string; json?: boolean }) => {
      await run(async () => {
        if (deps.isMainAgent()) deps.fail("pickle-wait cannot be called from the Picky main agent; Picky reports the Pickle's completion to you", 64);
        const timeoutMs = options.timeout === undefined ? null : cliInput(deps, () => parseAlarmDuration(options.timeout!));
        const target = await findPickle(deps, reference);
        const waitingOn = waitingNote(target);
        if (waitingOn) deps.note(waitingOn);
        const event = await deps.send({ type: "awaitPickleSessionTerminal", sessionId: target.id }, matchPickleSessionUpdated, { timeoutMs });
        printTerminalResult(deps, terminalResult(event.session), options.json);
      });
    });

  program
    .command("pickle-queue <pickle>")
    .description("List what waits for a Pickle: queued steers and follow-ups, and scheduled messages. <pickle> is a session id, latest, or a title.")
    .option("--cancel <item-id>", "Remove one queued input or cancel one scheduled message")
    .option("--send-now <item-id>", "Send one scheduled message now, or move one queued follow-up ahead so the Pickle takes it at its next step (a queued steer cannot be)")
    .option("--clear", "Remove every queued steer and follow-up; scheduled messages stay")
    .option("--json", "Emit { schemaVersion: 1, id, queuedSteers, queuedFollowUps, scheduledMessages } to stdout")
    .addHelpText("after", `
Text output: one line per item, "<kind>\\t<item id>\\t<time>\\t<text>", where kind is
steer, followUp, or scheduled, and the time is when it was queued or when it is due.

Examples:
  $ picky pickle-queue pickle-abc
  $ picky pickle-queue pickle-abc --cancel sched-1
  $ picky pickle-queue latest --send-now followup-2
`)
    .action(async (reference: string, options: QueueOptions) => {
      await run(async () => {
        const chosen = [options.cancel !== undefined, options.sendNow !== undefined, options.clear === true].filter(Boolean).length;
        if (chosen > 1) deps.fail("Pass at most one of --cancel, --send-now, or --clear", 64);
        const session = await findPickle(deps, reference);
        if (chosen === 0) {
          const queue = pickleQueue(session);
          printResult(deps, options.json, queue, formatPickleQueue(queue, deps.now()));
          return;
        }
        const { frame, line } = queueAction(deps, session, options);
        if (frame.type === "cancelScheduledMessage" || frame.type === "sendScheduledMessageNow") await sendDelayedActionCommand(deps, frame);
        else await deps.send(frame, matchAck, { timeoutMs: RUNTIME_ACTION_TIMEOUT_MS });
        const itemId = options.cancel ?? options.sendNow;
        printResult(deps, options.json, { id: session.id, action: frame.type, ...(itemId !== undefined ? { itemId } : {}) }, line);
      });
    });
}

/** What a Pickle that is not running waits for before the wait can end, or nothing when it runs or already ended. */
export function waitingNote(session: PickyAgentSession): string | undefined {
  if (session.pendingExtensionUiRequest) {
    return `picky: ${session.id} waits for an answer and will not finish until it gets one (\`picky pickle-show ${session.id}\` shows the question).`;
  }
  if (session.status === "waiting_for_input") return `picky: ${session.id} has nothing to do until it gets a message.`;
  return undefined;
}

interface QueueEntry {
  id?: string;
  text: string;
  enqueuedAt: string;
}

export interface PickleQueue {
  id: string;
  queuedSteers: QueueEntry[];
  queuedFollowUps: QueueEntry[];
  scheduledMessages: Array<{ id: string; text: string; dueAt: string }>;
}

/** What waits for the Pickle, with the user's own text for a queued item (not the prompt envelope the runtime holds). */
export function pickleQueue(session: PickyAgentSession): PickleQueue {
  const entry = (item: PickyQueueItem): QueueEntry => ({
    ...(item.id !== undefined ? { id: item.id } : {}),
    text: clip(item.displayText ?? item.text, QUEUE_TEXT_MAX_CHARS),
    enqueuedAt: item.enqueuedAt,
  });
  return {
    id: session.id,
    queuedSteers: (session.queuedSteers ?? []).map(entry),
    queuedFollowUps: (session.queuedFollowUps ?? []).map(entry),
    scheduledMessages: (session.scheduledMessages ?? []).map((message) => ({ id: message.id, text: message.text, dueAt: message.dueAt })),
  };
}

export function formatPickleQueue(queue: PickleQueue, now: Date): string[] {
  const lines = [
    ...queue.queuedSteers.map((item) => `steer\t${item.id ?? "-"}\t${formatAlarmTime(item.enqueuedAt, now)}\t${oneLine(item.text)}`),
    ...queue.queuedFollowUps.map((item) => `followUp\t${item.id ?? "-"}\t${formatAlarmTime(item.enqueuedAt, now)}\t${oneLine(item.text)}`),
    ...queue.scheduledMessages.map((item) => `scheduled\t${item.id}\t${formatAlarmTime(item.dueAt, now)}\t${oneLine(clip(item.text, QUEUE_TEXT_MAX_CHARS))}`),
  ];
  return lines.length > 0 ? lines : [`(nothing waits for ${queue.id})`];
}

function queueAction(deps: CliDeps, session: PickyAgentSession, options: QueueOptions): { frame: { type: string; [key: string]: unknown }; line: string } {
  const sessionId = session.id;
  if (options.clear) return { frame: { type: "clearQueue", sessionId, kind: "all" }, line: `Cleared the queued input of ${sessionId}` };
  const itemId = (options.cancel ?? options.sendNow)!;
  const scheduled = (session.scheduledMessages ?? []).some((message) => message.id === itemId);
  const steer = (session.queuedSteers ?? []).some((item) => item.id === itemId);
  const followUp = (session.queuedFollowUps ?? []).some((item) => item.id === itemId);
  if (!scheduled && !steer && !followUp) deps.fail(`Nothing with id ${itemId} waits for ${sessionId}; run \`picky pickle-queue ${sessionId}\` to see the ids`, 1);
  if (options.cancel !== undefined) {
    return scheduled
      ? { frame: { type: "cancelScheduledMessage", sessionId, scheduledId: itemId }, line: `Cancelled scheduled message ${itemId} of ${sessionId}` }
      : { frame: { type: "removeQueuedInput", sessionId, itemId }, line: `Removed queued input ${itemId} of ${sessionId}` };
  }
  if (scheduled) return { frame: { type: "sendScheduledMessageNow", sessionId, scheduledId: itemId }, line: `Sent scheduled message ${itemId} to ${sessionId} now` };
  if (!followUp) deps.fail(`${itemId} is a queued steer; it is sent at the Pickle's next steering point and cannot be sent now`, 64);
  return { frame: { type: "sendQueuedFollowUpNow", sessionId, itemId }, line: `Moved queued follow-up ${itemId} of ${sessionId} ahead; the Pickle takes it at its next step` };
}
