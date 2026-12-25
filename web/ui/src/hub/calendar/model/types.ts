/**
 * What the Calendar page draws. Times are milliseconds since 1970. The meeting and the event are the Host's own
 * (`agentd/src/host/meeting-protocol.ts`), cut to what the calendar reads; a job is what the Mac reads from Cron's files
 * (Picky/App/PickyCronJobReader.swift) and the Host lists for these pages (`cronJobsSnapshot`).
 */
export interface MeetingActionCounts {
  total: number;
  open: number;
  handing: number;
  running: number;
}

export interface MeetingEvent {
  title: string;
  start: number;
  end?: number;
  /** `google:<event id>`. */
  ref?: string;
  /** The recurring event it is an occurrence of. */
  seriesRef?: string;
}

export interface CalendarMeeting {
  id: string;
  title: string;
  source: "planned" | "recorded" | "imported" | "virtual";
  status: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  event?: MeetingEvent;
  /** The names of those who were there. */
  people: readonly string[];
  actionCounts: MeetingActionCounts;
  autoRecord?: boolean;
  briefingItemId?: string;
}

export interface CalendarAttendee {
  name: string;
  self?: boolean;
  response?: string;
}

export interface CalendarEvent {
  ref: string;
  title: string;
  start: number;
  end?: number;
  allDay: boolean;
  status: "confirmed" | "tentative" | "cancelled";
  attendees: readonly CalendarAttendee[];
  location?: string;
  conferenceUrl?: string;
  seriesRef?: string;
  /** The user took the recurring event out of meeting mode. */
  seriesExcluded?: boolean;
}

export type GoogleStatus = "loading" | "listed" | "notConnected" | "failed";

/** Why an enabled job cannot run (`PickyCronJobBlocker`). */
export interface JobBlocker {
  reason: "missingFolder" | "failingGuard";
  cwd?: string;
  guardCommand?: string;
  lastError?: string;
  /** Failures of its check in a row; 0 when nobody counted. */
  streak: number;
  since?: number;
  lastCheck?: number;
}

export interface JobExecution {
  at: number;
  /** Absent when the log kept none: never a success. */
  exitCode?: number;
}

export interface CronJob {
  id: string;
  name: string;
  status: "running" | "failed" | "completed" | "active" | "disabled";
  isEnabled: boolean;
  /** Five fields. Without them the job runs once, at `nextRunAt`. */
  schedule?: string;
  /** The time a one-time job was given, as Cron wrote it. */
  runAtText?: string;
  once?: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
  completedAt?: number;
  lastExitCode?: number;
  /** When the run `lastRunAt` ended has begun, from its log's name: Cron writes only the end. */
  lastRunStartedAt?: number;
  createdAt?: number;
  promptFile?: string;
  executions: readonly JobExecution[];
  /** Only a part of the period's runs was read. */
  isHistoryTruncated?: boolean;
  /** The job hands its instructions to a conversation. */
  session?: { sessionFile?: string };
  blocker?: JobBlocker;
  /** It checks a command first, and runs only when that says so. */
  hasGuard?: boolean;
  /** The first heading of its instructions, for a job whose name is an identifier. */
  promptTitle?: string;
}

export type JobsRead =
  | { kind: "jobs"; jobs: readonly CronJob[] }
  | { kind: "missing" | "empty" | "malformed" | "unsupportedVersion" | "unreadable" };

/** Whether Cron is in place (`PickyHubPluginItem` with the id `cron`). */
export interface CronPackage {
  isInstalled: boolean;
  isBusy: boolean;
  error?: string;
  /** Other copies of its tool, by path. */
  conflicts: readonly string[];
  canRemoveConflicts: boolean;
}

export type Instructions =
  | { kind: "loaded"; text: string; isHistorical: boolean }
  | { kind: "loading" | "missing" | "unreadable" | "unsafePath" | "tooLarge" };

/** What came of an action on a job that cannot run (`PickyCronJobRecoveryState`). */
export type RecoveryState = { kind: "working" } | { kind: "folderCreated"; at: number } | { kind: "failed"; message: string };

export interface CalendarData {
  meetings: readonly CalendarMeeting[];
  events: readonly CalendarEvent[];
  google: GoogleStatus;
  /** Undefined while the plugin list has no Cron at all. */
  cron?: CronPackage;
  /** Undefined until it was read once. */
  jobs?: JobsRead;
  /** The folder with Cron's files, named to the agent when it is asked about a job. */
  cronFolder: string;
  /** The meeting being recorded now. */
  recording?: CalendarMeeting;
  /** Item ids with a request under way. */
  busy: ReadonlySet<string>;
  /** The last failure of a request, by item id. */
  failures: Readonly<Record<string, string>>;
  recovery: Readonly<Record<string, RecoveryState>>;
}

export interface CalendarActions {
  /** Reads the jobs with their runs, and the events, of this period. `force`: past what the Host remembers. */
  load(period: { start: number; end: number }, force: boolean): void;
  installCron(): void;
  removeCronConflicts(): void;
  /** `switching`: another recording ends for it. */
  startRecording(target: { meetingId: string } | { event: CalendarEvent }, switching: boolean): void;
  setAutoRecord(meetingId: string, isOn: boolean): void;
  planMeeting(event: CalendarEvent): void;
  openMeeting(meetingId: string): void;
  linkMeeting(meetingId: string, event: CalendarEvent): void;
  setSeriesExcluded(itemId: string, seriesRef: string, isExcluded: boolean, title: string): void;
  openLink(url: string): void;
  readInstructions(jobId: string, ranAt: number | undefined): Promise<Instructions>;
  /** Sends the job's facts to the main conversation. False when it could not be sent; `recovery` then says why. */
  askAboutJob(jobId: string, message: string): Promise<boolean>;
  createJobFolder(jobId: string): void;
  deleteJob(jobId: string): void;
  copy(text: string): void;
}
