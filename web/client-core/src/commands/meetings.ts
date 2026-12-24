/** The Hub's Meetings and Calendar pages: one command per button, each the Host's own (`agentd/src/host/meeting-protocol.ts`). */
import { z } from "zod";
import type { MeetingDetail } from "@src/domain/meeting";
import { MeetingCommandSchema, type MeetingCommand } from "@src/host/meeting-protocol";
import type { HostFrame } from "../host/host-client";
import type { CommandName, MeetingChanges } from "../page/protocol";
import { ask, CommandRefusal, Id, type CommandContext, type Row, type Rows } from "./context";

/** An import copies the file before it answers (P11-010). */
const MEETING_TIMEOUT_MS = 90_000;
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
};

/** What the Host takes, without what client-core fills in. A page cannot speak for a session (`callerContext`). */
const ENVELOPE = new Set(["id", "protocolVersion", "type", "caller", "callerContext"]);
function argsOf(type: MeetingCommand["type"]): z.ZodObject {
  const option = MeetingCommandSchema.options.find((one) => one.shape.type.value === type)!;
  return z.strictObject(Object.fromEntries(Object.entries(option.shape).filter(([key]) => !ENVELOPE.has(key))) as z.ZodRawShape);
}

type Answer = HostFrame & { meeting?: MeetingDetail };

async function change(context: CommandContext, type: MeetingCommand["type"], args: object): Promise<Answer> {
  // Not `ask`: without an answer it may have happened.
  return await context.host.request({ ...args, type }, { timeoutMs: MEETING_TIMEOUT_MS }) as Answer;
}

function read(context: CommandContext, command: { type: MeetingCommand["type"] } & Record<string, unknown>, signal: AbortSignal): Promise<HostFrame> {
  return ask(context, command, { signal, reply: "meetingCommandResult", timeoutMs: MEETING_TIMEOUT_MS });
}

/** One meeting in full, for the topic of it. */
export async function readMeeting(host: CommandContext["host"], meetingId: string): Promise<MeetingDetail> {
  const { meeting } = await host.request({ type: "getMeeting", meetingId }, { timeoutMs: MEETING_TIMEOUT_MS }) as Answer;
  if (!meeting) throw new CommandRefusal("noReply", "The Host answered without the meeting.");
  return meeting;
}

type MeetingRow = Extract<CommandName, `meeting.${string}` | `calendar.${string}` | `cron.${string}`>;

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
  "cron.remove": {
    args: z.object({ jobId: Id }),
    run: async ({ jobId }, context) => {
      const { ok, errorCode, errorMessage } = await context.host.request({ type: "removeCronJob", cronJobId: jobId }, { timeoutMs: CRON_TIMEOUT_MS });
      if (ok !== true) throw new CommandRefusal(typeof errorCode === "string" ? errorCode : "failed", typeof errorMessage === "string" ? errorMessage : "Cron job change failed.");
      return null;
    },
  },
};
