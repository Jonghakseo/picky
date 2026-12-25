/**
 * What the Hub's Meetings, Calendar, Inbox, and Conversation pages say to client-core. `protocol.ts` joins it to the rest. Types only.
 *
 * A meeting command takes the arguments of the Host command behind it (`agentd/src/host/meeting-protocol.ts`), under the Host's names,
 * and is refused with the Host's code.
 */
import type { InboxItem, InboxItemSummary, InboxUsage } from "@src/domain/inbox";
import type { CalendarEvent, MeetingDetail, MeetingPersona, MeetingSearchHit, MeetingSegment, MeetingSettings, MeetingStatus, MeetingSummary } from "@src/domain/meeting";
import type { MeetingCommand } from "@src/host/meeting-protocol";
import type { MainMessage, Newest, SessionStatus } from "./protocol";

/* Topics ------------------------------------------------------------------------------------------------------------------- */

/** The first items of a longer list, in the Host's order. */
export interface FirstOf<T> {
  items: T[];
  /** How many more there are. Its `*.list` command pages through them. */
  more: number;
  /** Changes whenever a page read earlier is out of date. */
  moreVersion: number;
}

export interface MeetingsState {
  /** The Host sent its list on this connection: an empty one is now really empty. */
  loaded: boolean;
  /** The one that records first, then the newest first. */
  meetings: FirstOf<MeetingSummary>;
  /** Meetings with notes the user has not seen, in the whole list. */
  unreadNotes: number;
  /** Null until the Host sent them. */
  settings: MeetingSettings | null;
  personas: MeetingPersona[];
}

/** `meeting/<id>`: one meeting in full. It is read again whenever the Host changed the meeting. */
export type MeetingState =
  | { availability: "loading" }
  /** Not in the Host's list. */
  | { availability: "missing" }
  /** The Host would not say. It is asked again when the meeting changes, and for the next page that opens it. */
  | { availability: "failed" }
  | { availability: "ready"; meeting: MeetingDetail };

/** The Hub's inbox. `inbox` is the dock's news of it. */
export interface MailboxState {
  loaded: boolean;
  /** Of the Host's list. It starts again with another connection. */
  revision: number;
  /** Scheduled ones by arrival, then the newest first. Without bodies: `mailbox.item` reads one. */
  items: FirstOf<InboxItemSummary>;
  usage: InboxUsage | null;
}

/** A job as the Host lists it (`cronJobsSnapshot`), in the pages' words. Times are milliseconds since 1970. */
export interface CronJobSummary {
  id: string;
  name: string;
  status: "running" | "failed" | "completed" | "active" | "disabled";
  isEnabled: boolean;
  schedule?: string;
  runAtText?: string;
  once?: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
  completedAt?: number;
  lastExitCode?: number;
  lastRunStartedAt?: number;
  createdAt?: number;
  promptFile?: string;
  promptTitle?: string;
  /** `pickleId`: the Pickle that keeps the session. */
  session?: { sessionId?: string; sessionFile?: string; pickleId?: string };
  hasGuard?: boolean;
  blocker?: { reason: "missingFolder" | "failingGuard"; cwd?: string; guardCommand?: string; lastError?: string; streak: number; since?: number; lastCheck?: number };
}
export interface CronJobsSnapshot {
  state: "jobs" | "missing" | "empty" | "malformed" | "unsupportedVersion" | "unreadable";
  /** With `malformed` and `unreadable` the ones last read well. */
  jobs: CronJobSummary[];
  /** Cron's own folder. */
  folder: string;
}
export interface CronJobRuns {
  jobId: string;
  /** Without an exit code the run left no result: never a success. */
  executions: Array<{ at: number; exitCode?: number }>;
  isTruncated: boolean;
}
export type CronInstructions = { state: "loaded"; text: string; isHistorical: boolean } | { state: "missing" | "unreadable" | "unsafePath" | "tooLarge" };
/** Null while the Host has not said anything about Cron's jobs. */
export interface CronJobsState {
  snapshot: CronJobsSnapshot | null;
}

/** A Pickle the main agent handed work to, in the dock or archived. One that was deleted is not among them. */
export interface HandedPickleState {
  title: string;
  status: SessionStatus;
  lastSummary?: string;
  archived: boolean;
  /** Its end shows a system notification. */
  notifies: boolean;
}
export interface HandedPicklesState {
  pickles: Record<string, HandedPickleState>;
}

export interface HubHomeTopicStates {
  meetings: MeetingsState;
  mailbox: MailboxState;
  cronJobs: CronJobsState;
  /** The Pickles named by the decisions of `main`. */
  handedPickles: HandedPicklesState;
}
export type MeetingTopic = `meeting/${string}`;

/* Commands ----------------------------------------------------------------------------------------------------------------- */

type HostArgs<T extends MeetingCommand["type"]> = Omit<Extract<MeetingCommand, { type: T }>, "id" | "protocolVersion" | "type" | "caller" | "callerContext">;
/** The meeting after the change. The topics carry the rest. */
export type ChangedMeeting = { meetingId: string; status: MeetingStatus };

/** The page's name of each command that changes something, and the Host's. */
export interface MeetingChanges {
  "meeting.edit": "editMeeting";
  "meeting.retranscribe": "retranscribeMeeting";
  "meeting.useTranscript": "useMeetingTranscript";
  /** `scheduledOnly`: only when a voice that got a name left the notes waiting. */
  "meeting.summarize": "summarizeMeeting";
  "meeting.nameVoice": "setMeetingVoiceName";
  "meeting.setContext": "setMeetingContext";
  "meeting.setMemo": "setMeetingMemo";
  "meeting.addMaterial": "addMeetingMaterial";
  "meeting.removeMaterial": "removeMeetingMaterial";
  "meeting.rereadMaterial": "rereadMeetingMaterial";
  "meeting.setMaterialText": "setMeetingMaterialText";
  "meeting.setActionDone": "setMeetingActionDone";
  "meeting.removeAction": "removeMeetingAction";
  "meeting.handOff": "handOffMeetingActions";
  "meeting.linkEvent": "linkMeetingEvent";
  "meeting.unlinkEvent": "unlinkMeetingEvent";
  "meeting.plan": "planMeeting";
  /** Refused with `meetingNoWorker` while nothing here records. */
  "meeting.startRecording": "startMeetingRecording";
  "meeting.setAutoRecord": "setMeetingAutoRecord";
  "meeting.writeBriefing": "writeMeetingBriefing";
  "meeting.delete": "deleteMeeting";
  "meeting.deleteAudio": "deleteMeetingAudio";
  "meeting.setSeriesExcluded": "setMeetingSeriesExcluded";
  "meeting.startVirtual": "startVirtualMeeting";
  "meeting.continueVirtual": "continueVirtualMeeting";
  "meeting.savePersona": "saveMeetingPersona";
  "meeting.deletePersona": "deleteMeetingPersona";
  /** The starting personas in the user's language. The Host takes them once ever, so a page may offer them on every connection. */
  "meeting.seedPersonas": "seedMeetingPersonas";
  "meeting.changeSettings": "setMeetingSettings";
  "meeting.markNotesRead": "markMeetingNotesRead";
  /** Without a meeting: the one that records. */
  "meeting.pauseRecording": "pauseMeetingRecording";
  "meeting.resumeRecording": "resumeMeetingRecording";
  "meeting.stopRecording": "stopMeetingRecording";
  "meeting.addMemo": "addMeetingMemo";
  /** Keeps what Groq transcribed and does the rest on this computer. */
  "meeting.finishTranscript": "finishMeetingTranscriptWithApple";
}

export type MeetingChangeCommands = { [N in keyof MeetingChanges]: { args: HostArgs<MeetingChanges[N]>; result: { meeting: ChangedMeeting | null } } };

type Done = null;

export interface HubHomeCommands extends MeetingChangeCommands {
  /** Meetings after the ones in the topic, or after an earlier page: `from` is how many the page holds. */
  "meeting.list": { args: { from: number }; result: FirstOf<MeetingSummary> };
  "meeting.search": { args: HostArgs<"searchMeetings">; result: { hits: MeetingSearchHit[] } };
  "meeting.transcript": { args: HostArgs<"getMeetingTranscript">; result: { segments: MeetingSegment[] } };
  /** `path` is a file of this computer, as the shell named it. `duplicate`: the same content was imported before, as this meeting. */
  "meeting.importFile": { args: HostArgs<"importMeeting">; result: { meetingId: string; duplicate: boolean } };
  /** At most 62 days. */
  "calendar.events": { args: { from: string; to: string }; result: { state: "listed" | "notConnected"; events: Array<CalendarEvent & { seriesExcluded?: boolean }> } };
  "mailbox.list": { args: { from: number }; result: FirstOf<InboxItemSummary> };
  /** With body and attachments. Reading it does not mark it opened (`inbox.markOpened`). */
  "mailbox.item": { args: { itemId: string }; result: InboxItem };
  "mailbox.setDone": { args: { itemId: string; done: boolean }; result: Done };
  /** `now` brings a scheduled item in at once. */
  "mailbox.reschedule": { args: { itemId: string; deliverAt: string } | { itemId: string; now: true }; result: Done };
  "mailbox.remove": { args: { itemId: string }; result: Done };
  /** One of the item's own attachments, in its program or in the file manager. */
  "mailbox.openAttachment": { args: { itemId: string; path: string; reveal?: boolean }; result: Done };
  /** The runs that really were, from `from` up to `to`, of the jobs that have some. `isTruncated`: there were more than the Host reads. */
  "cron.runs": { args: { from: string; to: string }; result: { jobs: CronJobRuns[] } };
  /** What the job is told to do; with `ranAt` what it was told in that run, or today's words with `isHistorical` false. */
  "cron.instructions": { args: { jobId: string; ranAt?: string }; result: CronInstructions };
  /** Reads Cron's files again now; the topic carries what changed. */
  "cron.refresh": { args: Record<string, never>; result: Done };
  /** Makes the working folder a blocked job lost, empty. Refused with `cronJobFolderNotMissing`, `...IsFile`, or `...Failed`. */
  "cron.createFolder": { args: { jobId: string }; result: Done };
  /** Its files stay. Refused with `running`, `notFound`, `unreadable`, or `unavailable`. */
  "cron.remove": { args: { jobId: string }; result: Done };
  /** Messages of the main conversation older than what `main` carries, oldest first: the ones right before `before`. */
  "main.messages": { args: { before: string }; result: Newest<MainMessage> };
  /** What continues the main conversation in a terminal of this computer. Refused with `notFound` when Pi has no session of it yet. */
  "main.resumeCommand": { args: Record<string, never>; result: { command: string } };
}
