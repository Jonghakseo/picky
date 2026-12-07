import type { Command } from "commander";
import type { EventEnvelope } from "../protocol.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";
import type { CliDeps } from "./cli-deps.js";

/** `picky alarm-*`: a message Picky shows, plays, and reads aloud at a set time. The Host keeps the alarms and rings them. */

type AlarmCommandResult = Extract<EventEnvelope, { type: "alarmCommandResult" }>;
type CliAlarm = AlarmCommandResult["alarms"][number];

function matchAlarmCommandResult(event: EventEnvelope, commandId: string): AlarmCommandResult | null {
  return event.type === "alarmCommandResult" && event.commandId === commandId ? event : null;
}

export function describeAlarm(alarm: CliAlarm): string {
  const label = alarm.label ? `[${alarm.label}] ` : "";
  return `${alarm.id}  ${formatAlarmTime(alarm.fireAt)}  ${alarm.state}  ${label}${alarm.message}`;
}

export function registerAlarmCommands(program: Command, deps: CliDeps): void {
  const runWithErrorHandling = deps.run;
  const fail = deps.fail;
  const sendAlarmCommand = (command: { type: string; [key: string]: unknown }): Promise<AlarmCommandResult> => deps.send(command, matchAlarmCommandResult);
  const alarmTimeInput = <T>(parse: () => T): T => {
    try {
      return parse();
    } catch (error) {
      if (error instanceof AlarmTimeError) fail(error.message, 64);
      throw error;
    }
  };
  const printAlarmResult = (result: AlarmCommandResult, json: boolean | undefined, line: string): void => {
    if (json) {
      deps.write(`${JSON.stringify({ schemaVersion: 1, ...(result.alarm ? { alarm: result.alarm } : {}), alarms: result.alarms }, null, 2)}\n`);
      return;
    }
    deps.write(`${line}\n`);
  };

  program
    .command("alarm-add <message>")
    .description("Set an alarm. At its time Picky shows <message> in the dock until it is dismissed, plays a sound, and reads it aloud when idle.")
    .option("--at <time>", 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
    .option("--in <duration>", "From now, such as 10m, 1h, or 1h30m")
    .option("--label <name>", "Short name to find the alarm again, such as leave")
    .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
    .addHelpText("after", `
Pass exactly one of --at or --in. A time that already passed today is an
error, not tomorrow; pass a date for another day.

Examples:
  $ picky alarm-add "Leave work in 10 minutes" --at 18:20 --label leave
  $ picky alarm-add "Time to take your medicine" --in 30m
  $ picky alarm-add "Prepare for standup" --at "2026-10-24 09:50"
`)
    .action(async (message: string, options: { at?: string; in?: string; label?: string; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        if ((options.at === undefined) === (options.in === undefined)) fail("Pass exactly one of --at or --in", 64);
        const fireAt = alarmTimeInput(() => options.at !== undefined
          ? parseAlarmAt(options.at)
          : new Date(Date.now() + parseAlarmDuration(options.in!)));
        const result = await sendAlarmCommand({
          type: "addAlarm",
          fireAt: fireAt.toISOString(),
          message,
          ...(options.label?.trim() ? { label: options.label.trim() } : {}),
        });
        const alarm = result.alarm!;
        printAlarmResult(result, options.json, `Alarm set for ${formatAlarmTime(alarm.fireAt)} (${alarm.id})`);
      });
    });

  program
    .command("alarm-list")
    .description("List alarms, soonest first. States: scheduled, ringing (shown until dismissed), missed (its time passed while the Mac slept or Picky was closed).")
    .option("--json", "Emit { schemaVersion: 1, alarms } to stdout")
    .action(async (options: { json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const result = await sendAlarmCommand({ type: "listAlarms" });
        printAlarmResult(result, options.json, result.alarms.length === 0 ? "(no alarms)" : result.alarms.map(describeAlarm).join("\n"));
      });
    });

  program
    .command("alarm-cancel [alarm-id]")
    .description("Cancel a scheduled alarm, or dismiss a ringing or missed one.")
    .option("--label <name>", "Cancel the alarm with this label instead of an id; fails when several alarms share it")
    .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
    .addHelpText("after", `
Examples:
  $ picky alarm-cancel alarm-1a2b3c4d
  $ picky alarm-cancel --label leave
`)
    .action(async (alarmId: string | undefined, options: { label?: string; json?: boolean }) => {
      await runWithErrorHandling(async () => {
        if ((alarmId === undefined) === (options.label === undefined)) fail("Pass exactly one of an alarm id or --label", 64);
        let id = alarmId;
        if (options.label !== undefined) {
          const label = options.label.trim();
          const matches = (await sendAlarmCommand({ type: "listAlarms" })).alarms.filter((alarm) => alarm.label === label);
          if (matches.length === 0) fail(`No alarm with label: ${label}`, 1);
          if (matches.length > 1) fail(`Several alarms have label ${label}; pass an id:\n${matches.map(describeAlarm).join("\n")}`, 1);
          id = matches[0]!.id;
        }
        const result = await sendAlarmCommand({ type: "removeAlarm", alarmId: id });
        printAlarmResult(result, options.json, `Alarm removed (${id})`);
      });
    });

  program
    .command("alarm-snooze <alarm-id> [duration]")
    .description("Ring the alarm again after [duration] (default 5m), whatever its state.")
    .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
    .action(async (alarmId: string, duration: string | undefined, options: { json?: boolean }) => {
      await runWithErrorHandling(async () => {
        const ms = alarmTimeInput(() => parseAlarmDuration(duration ?? "5m"));
        const result = await sendAlarmCommand({ type: "snoozeAlarm", alarmId, minutes: Math.round(ms / 60_000) });
        printAlarmResult(result, options.json, `Alarm snoozed until ${formatAlarmTime(result.alarm!.fireAt)} (${alarmId})`);
      });
    });
}
