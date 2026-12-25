/** The Hub's Meetings and Calendar pages: one command per button, each the Host's own (`agentd/src/host/meeting-protocol.ts`). */
import { z } from "zod";
import type { MeetingDetail, MeetingSegment } from "@src/domain/meeting";
import { CronJobsResultSchema, type CronJobsResult } from "@src/host/cron-jobs/cron-jobs-protocol";
import { MeetingCommandSchema, type MeetingCommand } from "@src/host/meeting-protocol";
import type { HostFrame } from "../host/host-client";
import type { CommandName, MeetingChanges } from "../page/protocol";
import { ask, CommandRefusal, Id, Nothing, type CommandContext, type Row, type Rows } from "./context";

/** An import copies the file before it answers (P11-010). */
export const MEETING_TIMEOUT_MS = 90_000;
/** `PickyCronJobClient.remove`. */
const CRON_TIMEOUT_MS = 30_000;

const CHANGES: MeetingChanges = {
  "meeting.edit": "editMeeting",
  "meeting.retranscribe": "retranscribeMeeting",
  "meeting.useTranscript": "useMeetingTranscript",
  "meeting.summarize": "summarizeMeeting",
  "meeting.nameVoice": "setMeetingVoiceName",
  "meeting.setContext": "setMeetingContext",
  "meeting.setMemo": "setMeetingMemo",
  "meeting.addMaterial": "addMeetingMaterial",
  "meeting.removeMaterial": "removeMeetingMaterial",
  "meeting.rereadMaterial": "rereadMeetingMaterial",
  "meeting.setMaterialText": "setMeetingMaterialText",
  "meeting.setActionDone": "setMeetingActionDone",
  "meeting.removeAction": "removeMeetingAction",
  "meeting.handOff": "handOffMeetingActions",
  "meeting.linkEvent": "linkMeetingEvent",
  "meeting.unlinkEvent": "unlinkMeetingEvent",
  "meeting.plan": "planMeeting",
  "meeting.startRecording": "startMeetingRecording",
  "meeting.setAutoRecord": "setMeetingAutoRecord",
  "meeting.writeBriefing": "writeMeetingBriefing",
  "meeting.delete": "deleteMeeting",
  "meeting.deleteAudio": "deleteMeetingAudio",
  "meeting.setSeriesExcluded": "setMeetingSeriesExcluded",
  "meeting.startVirtual": "startVirtualMeeting",
  "meeting.continueVirtual": "continueVirtualMeeting",
  "meeting.savePersona": "saveMeetingPersona",
  "meeting.deletePersona": "deleteMeetingPersona",
  "meeting.seedPersonas": "seedMeetingPersonas",
  "meeting.changeSettings": "setMeetingSettings",
  "meeting.markNotesRead": "markMeetingNotesRead",
  "meeting.pauseRecording": "pauseMeetingRecording",
  "meeting.resumeRecording": "resumeMeetingRecording",
  "meeting.stopRecording": "stopMeetingRecording",
  "meeting.addMemo": "addMeetingMemo",
  "meeting.finishTranscript": "finishMeetingTranscriptWithApple",
};

/** What the Host takes, without what client-core fills in. A page cannot speak for a session (`callerContext`). */
const ENVELOPE = new Set(["id", "protocolVersion", "type", "caller", "callerContext"]);
function argsOf(type: MeetingCommand["type"]): z.ZodObject {
  const option = MeetingCommandSchema.options.find((one) => one.shape.type.value === type)!;
  return z.strictObject(Object.fromEntries(Object.entries(option.shape).filter(([key]) => !ENVELOPE.has(key))) as z.ZodRawShape);
}

const IsoTime = z.string().refine((text) => !Number.isNaN(Date.parse(text)), "not a time").transform((text) => new Date(text).toISOString());

async function readCron(context: CommandContext, command: CronJobsRead, signal: AbortSignal): Promise<CronJobsResult> {
  const parsed = CronJobsResultSchema.safeParse((await ask(context, command, { signal, reply: "cronJobsResult", timeoutMs: CRON_TIMEOUT_MS })).result);
  if (!parsed.success) throw new CommandRefusal("noReply", "The Host's answer about the scheduled jobs could not be read.");
  return parsed.data;
}
type CronJobsRead = { type: "readCronRuns"; start: string; end: string } | { type: "readCronJobInstructions"; cronJobId: string; runAt?: string };

type Answer = HostFrame & { meeting?: MeetingDetail };

async function change(context: CommandContext, type: MeetingCommand["type"], args: object): Promise<Answer> {
  // Not `ask`: without an answer it may have happened.
  return await context.host.request({ ...args, type }, { timeoutMs: MEETING_TIMEOUT_MS }) as Answer;
}

function read(context: CommandContext, command: { type: MeetingCommand["type"] } & Record<string, unknown>, signal: AbortSignal): Promise<HostFrame> {
  return ask(context, command, { signal, reply: "meetingCommandResult", timeoutMs: MEETING_TIMEOUT_MS });
}

/** What was said up to a moment. */
export async function readTranscript(host: CommandContext["host"], meetingId: string, toMs: number): Promise<MeetingSegment[]> {
  const { segments = [] } = await host.request({ type: "getMeetingTranscript", meetingId, toMs }, { timeoutMs: MEETING_TIMEOUT_MS }) as HostFrame & { segments?: MeetingSegment[] };
  return segments;
}

/** One meeting in full, for the topic of it. */
export async function readMeeting(host: CommandContext["host"], meetingId: string): Promise<MeetingDetail> {
  const { meeting } = await host.request({ type: "getMeeting", meetingId }, { timeoutMs: MEETING_TIMEOUT_MS }) as Answer;
  if (!meeting) throw new CommandRefusal("noReply", "The Host answered without the meeting.");
  return meeting;
}

type MeetingRow = Exclude<Extract<CommandName, `meeting.${string}` | `calendar.${string}` | `cron.${string}`>, "meeting.say" | "meeting.inspectFile" | "meeting.chooseFiles">;

function changeRow(type: MeetingCommand["type"]): Row<keyof MeetingChanges> {
  return {
    args: argsOf(type) as never,
    run: async (args, context) => {
      const { meeting } = await change(context, type, args);
      return { meeting: meeting ? { meetingId: meeting.id, status: meeting.status } : null };
    },
  };
}
const changeRows = Object.fromEntries(Object.entries(CHANGES).map(([name, type]) => [name, changeRow(type)])) as Rows<keyof MeetingChanges>;

export const MEETING_ROWS: Rows<MeetingRow> = {
  ...changeRows,
  "meeting.list": { args: z.object({ from: z.number().int().nonnegative() }), run: async ({ from }, context) => context.hubHome.meetings.page(from) },
  "meeting.search": {
    args: argsOf("searchMeetings") as never,
    run: async (args, context, signal) => ({ hits: ((await read(context, { type: "searchMeetings", ...args }, signal)).hits ?? []) as never }),
  },
  "meeting.transcript": {
    args: argsOf("getMeetingTranscript") as never,
    run: async (args, context, signal) => ({ segments: ((await read(context, { type: "getMeetingTranscript", ...args }, signal)).segments ?? []) as never }),
  },
  "meeting.importFile": {
    args: argsOf("importMeeting") as never,
    run: async (args, context) => {
      const { meeting, duplicate } = await change(context, "importMeeting", args);
      if (!meeting) throw new CommandRefusal("noReply", "The Host answered without the meeting.");
      return { meetingId: meeting.id, duplicate: duplicate === true };
    },
  },
  "calendar.events": {
    args: argsOf("listCalendarEvents") as never,
    run: async (args, context, signal) => {
      const { calendarEvents } = await read(context, { type: "listCalendarEvents", ...args }, signal);
      if (!calendarEvents) throw new CommandRefusal("noReply", "The Host answered without events.");
      return calendarEvents as never;
    },
  },
  "cron.runs": {
    args: z.object({ from: IsoTime, to: IsoTime }),
    run: async ({ from, to }, context, signal) => {
      const result = await readCron(context, { type: "readCronRuns", start: from, end: to }, signal);
      if (result.kind !== "runs") throw new CommandRefusal("noReply", "The Host answered without runs.");
      return { jobs: result.jobs.map(({ id, executions, historyTruncated }) => ({ jobId: id, isTruncated: historyTruncated, executions: executions.map(({ at, exitCode }) => ({ at: Date.parse(at), ...(exitCode === null ? {} : { exitCode }) })) })) };
    },
  },
  "cron.instructions": {
    args: z.object({ jobId: Id, ranAt: IsoTime.optional() }),
    run: async ({ jobId, ranAt }, context, signal) => {
      const result = await readCron(context, { type: "readCronJobInstructions", cronJobId: jobId, ...(ranAt === undefined ? {} : { runAt: ranAt }) }, signal);
      if (result.kind !== "instructions") throw new CommandRefusal("noReply", "The Host answered without instructions.");
      return result.state === "loaded" ? { state: "loaded", text: result.text ?? "", isHistorical: result.isHistorical } : { state: result.state };
    },
  },
  "cron.refresh": {
    args: Nothing,
    run: async (_args, context) => {
      await context.host.request({ type: "refreshCronJobs" }, { timeoutMs: CRON_TIMEOUT_MS });
      return null;
    },
  },
  "cron.createFolder": {
    args: z.object({ jobId: Id }),
    run: async ({ jobId }, context) => {
      await context.host.send({ type: "createCronJobFolder", cronJobId: jobId }, { timeoutMs: CRON_TIMEOUT_MS });
      return null;
    },
  },
  "cron.remove": {
    args: z.object({ jobId: Id }),
    run: async ({ jobId }, context) => {
      const { ok, errorCode, errorMessage } = await context.host.request({ type: "removeCronJob", cronJobId: jobId }, { timeoutMs: CRON_TIMEOUT_MS });
      if (ok !== true) throw new CommandRefusal(typeof errorCode === "string" ? errorCode : "failed", typeof errorMessage === "string" ? errorMessage : "Cron job change failed.");
      return null;
    },
  },
};
