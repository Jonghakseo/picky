import type { Command } from "commander";
import type { z } from "zod";
import { InboxCommandResultEventSchema } from "../host/inbox-protocol.js";
import { MeetingCommandResultEventSchema } from "../host/meeting-protocol.js";
import { formatAlarmTime } from "./alarm-time.js";
import { clip, oneLine, printResult, type CliDeps } from "./cli-deps.js";
import { fetchSessionSnapshot } from "./pickle-lookup.js";
import { PickyCliConnectionError } from "./ws-client.js";
import {
  summarizeAlarms,
  summarizeInbox,
  summarizeMain,
  summarizeMeetings,
  summarizePickles,
  type StatusAlarms,
  type StatusInbox,
  type StatusMain,
  type StatusMeetings,
  type StatusPickles,
} from "./status-summary.js";

/** `picky status`: one screen of what waits for the user, asked of each part in parallel. */

const PART_TIMEOUT_MS = 15_000;
const MAIN_AGENT_TEXT_MAX_CHARS = 200;

type InboxResult = z.infer<typeof InboxCommandResultEventSchema>;
type MeetingResult = z.infer<typeof MeetingCommandResultEventSchema>;

export interface StatusReport {
  picky: { version?: string; startedAt?: string };
  main?: StatusMain;
  pickles?: StatusPickles;
  inbox?: StatusInbox;
  alarms?: StatusAlarms;
  meetings?: StatusMeetings;
  unavailable: Array<{ part: string; reason: string }>;
}

function matchInbox(event: unknown, commandId: string): InboxResult | null {
  const parsed = InboxCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

function matchMeetings(event: unknown, commandId: string): MeetingResult | null {
  const parsed = MeetingCommandResultEventSchema.safeParse(event);
  return parsed.success && parsed.data.commandId === commandId ? parsed.data : null;
}

/** Each part on its own connection. A part that fails is reported as unavailable with its reason. */
export async function collectStatus(deps: CliDeps): Promise<{ report: StatusReport; errors: unknown[] }> {
  const connection = await deps.connection();
  const now = deps.now();
  const options = { timeoutMs: PART_TIMEOUT_MS };
  const parts = {
    main: deps.send({ type: "getMainAgentStatus" }, (event, commandId) => (event.type === "mainAgentStatus" && event.commandId === commandId ? event : null), options).then(summarizeMain),
    pickles: fetchSessionSnapshot(deps).then((snapshot) => summarizePickles(snapshot.sessions)),
    inbox: deps.send({ type: "listInboxItems", state: "new" }, matchInbox, options).then((result) => summarizeInbox(result.items ?? [])),
    alarms: deps.send({ type: "listAlarms" }, (event, commandId) => (event.type === "alarmCommandResult" && event.commandId === commandId ? event : null), options)
      .then((result) => summarizeAlarms(result.alarms)),
    meetings: Promise.all([
      deps.send({ type: "listMeetings", limit: 5 }, matchMeetings, options),
      deps.send({ type: "listMeetings", upcoming: true, limit: 3 }, matchMeetings, options),
    ]).then(([recent, upcoming]) => summarizeMeetings(recent.meetings ?? [], upcoming.meetings ?? [], now)),
  };
  const [main, pickles, inbox, alarms, meetings] = await Promise.allSettled([parts.main, parts.pickles, parts.inbox, parts.alarms, parts.meetings]);
  const report: StatusReport = {
    picky: { ...(connection.appVersion ? { version: connection.appVersion } : {}), ...(connection.startedAt ? { startedAt: connection.startedAt } : {}) },
    unavailable: [],
  };
  const errors: unknown[] = [];
  const take = <T>(part: keyof typeof parts, result: PromiseSettledResult<T>): T | undefined => {
    if (result.status === "fulfilled") return result.value;
    errors.push(result.reason);
    report.unavailable.push({ part, reason: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    return undefined;
  };
  const values = { main: take("main", main), pickles: take("pickles", pickles), inbox: take("inbox", inbox), alarms: take("alarms", alarms), meetings: take("meetings", meetings) };
  Object.assign(report, Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)));
  return { report, errors };
}

type TitleFormat = (value: string) => string;

export function formatStatus(report: StatusReport, options: { now: Date; mainAgent: boolean }): string[] {
  const time = (iso: string) => formatAlarmTime(iso, options.now);
  const title: TitleFormat = (value) => (options.mainAgent ? clip(oneLine(value), MAIN_AGENT_TEXT_MAX_CHARS) : oneLine(value));
  return [
    `Picky${report.picky.version ? ` ${report.picky.version}` : ""}${report.picky.startedAt ? `, running since ${time(report.picky.startedAt)}` : ""}`,
    ...(report.main ? mainLines(report.main, title) : []),
    ...(report.pickles ? pickleLines(report.pickles, title) : []),
    ...(report.inbox ? [`Inbox: ${report.inbox.new} new`, ...report.inbox.titles.map((itemTitle) => `  ${title(itemTitle)}`)] : []),
    ...(report.alarms ? alarmLines(report.alarms, title, time) : []),
    ...(report.meetings ? meetingLines(report.meetings, title, time) : []),
    ...report.unavailable.map((part) => `${part.part}: unavailable (${title(part.reason)})`),
  ];
}

function mainLines(main: StatusMain, title: TitleFormat): string[] {
  const lines = [`Main agent ${title(main.name) || "Picky"}: ${main.working ? "working" : "idle"}`];
  if (main.question) lines.push(`  waits for your answer: ${title(main.question)}`);
  if (main.activeTasks > 0 || main.pendingDecisions > 0) lines.push(`  tasks running or waiting: ${main.activeTasks}; hand-off decisions pending: ${main.pendingDecisions}`);
  return lines;
}

function pickleLines(pickles: StatusPickles, title: TitleFormat): string[] {
  return [
    `Pickles: ${pickles.running} running, ${pickles.waitingForYou} waiting for you, ${pickles.unread} unread, ${pickles.failed} failed`,
    ...pickles.needsYou.map((pickle) => {
      const what = pickle.reason === "question" ? `asks: ${title(pickle.questionTitle ?? "a question")}` : pickle.reason === "failed" ? "failed" : `unread (${pickle.status})`;
      return `  ${pickle.id}\t${what}\t${title(pickle.title)}`;
    }),
  ];
}

function alarmLines(alarms: StatusAlarms, title: TitleFormat, time: (iso: string) => string): string[] {
  if (alarms.attention.length === 0 && !alarms.next) return ["Alarms: none"];
  return [
    ...alarms.attention.map((alarm) => `Alarm ${alarm.state}: ${time(alarm.fireAt)} ${title(alarm.message)} (${alarm.id})`),
    ...(alarms.next ? [`Next alarm: ${time(alarms.next.fireAt)} ${title(alarms.next.message)} (${alarms.next.id})`] : []),
  ];
}

function meetingLines(meetings: StatusMeetings, title: TitleFormat, time: (iso: string) => string): string[] {
  if (!meetings.current && !meetings.nextPlanned) return ["Meetings: none now or planned"];
  const lines: string[] = [];
  if (meetings.current) lines.push(`Meeting ${meetings.current.status} now: ${title(meetings.current.title)} (${meetings.current.id})`);
  if (meetings.nextPlanned) lines.push(`Next meeting: ${meetings.nextPlanned.start ? `${time(meetings.nextPlanned.start)} ` : ""}${title(meetings.nextPlanned.title)} (${meetings.nextPlanned.id})`);
  return lines;
}

export function registerStatusCommand(program: Command, deps: CliDeps): void {
  program
    .command("status")
    .description("Show what waits for you in Picky on one screen: the main agent, Pickles that need you, new inbox items, alarms, and meetings.")
    .option("--json", "Emit { schemaVersion: 1, picky, main, pickles, inbox, alarms, meetings, unavailable } to stdout")
    .addHelpText("after", `
Pickles that need you: those waiting for an answer first, then failed ones you
have not seen, then other unread ones (at most ten). A part Picky could not
answer shows as unavailable with its reason; the command fails (exit 1) only
when every part does.
`)
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const mainAgent = deps.isMainAgent();
        if (mainAgent && options.json) deps.fail("--json is not available from the Picky main agent; read the text output", 64);
        const { report, errors } = await collectStatus(deps);
        if (errors.length === 5) {
          // Picky went away between reading its connection file and asking: report it as not running.
          if (errors.every((error) => error instanceof PickyCliConnectionError)) throw errors[0];
          deps.fail(`Picky did not answer: ${report.unavailable.map((part) => `${part.part}: ${part.reason}`).join("; ")}`, 1);
        }
        printResult(deps, options.json, report, formatStatus(report, { now: deps.now(), mainAgent }));
      });
    });
}
