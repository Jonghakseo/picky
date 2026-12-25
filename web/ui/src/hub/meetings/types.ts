/**
 * What the Meetings page is given and what it asks for. The shapes are the Host's own (`agentd/src/domain/meeting.ts`); recording,
 * playback, file dialogs and reading a media file are the shell's, so the page sees their results only.
 */
import type { ReadonlySignal } from "@preact/signals";
import type { InboxItemSummary } from "@src/domain/inbox";
import type { CalendarEvent, MeetingAttendee, MeetingDetail, MeetingEvent, MeetingPersona, MeetingSearchHit, MeetingSegment, MeetingSettings, MeetingStatus, MeetingSummary, MeetingTalkMode } from "@src/domain/meeting";

export type { CalendarEvent, MeetingAttendee, MeetingDetail, MeetingEvent, MeetingPersona, MeetingSearchHit, MeetingSegment, MeetingSettings, MeetingStatus, MeetingSummary, MeetingTalkMode };
export type { MeetingMaterial } from "@src/domain/meeting-material";
export type { MeetingAction, MeetingTranscriptRun, MeetingVoiceName } from "@src/domain/meeting";
export type MeetingNotes = NonNullable<MeetingDetail["notes"]>;
export type BriefingPostState = InboxItemSummary["state"];

/** Why a command did not go through: the Host's own code (`MeetingErrorCodeSchema`), or what the connection says. */
export interface MeetingFailure {
  code: string;
}

/** The other side and the way of talking the next start sheet opens on (`PickyVirtualMeetingSettings`). */
export interface RememberedTalk {
  personaId?: string;
  mode: MeetingTalkMode;
}

/** The folder lists of the dock, also with folders that are gone since (`folders.exist` tells). */
export interface HandOffFolders {
  pinned: readonly string[];
  frequent: readonly string[];
  recent: readonly string[];
}

export interface MeetingsData {
  /** Undefined until the Host sent its first list. */
  meetings: readonly MeetingSummary[] | undefined;
  settings?: MeetingSettings;
  personas: readonly MeetingPersona[];
  /** The meeting chosen with `actions.select`, once it arrived in full. */
  detail?: MeetingDetail;
  /** The state of the briefing posts in the mailbox, by item. One that is not there was deleted. */
  briefingPosts: Readonly<Record<string, BriefingPostState>>;
  /** Absent leaves the hand-off's folder field without a list. */
  folders?: HandOffFolders;
  remembered: RememberedTalk;
  /** The system can hear the end of speech by itself. */
  hasHandsFree: boolean;
}

/** A file to import, as the shell reads it. */
export interface ImportFile {
  path: string;
  name: string;
  bytes: number;
  /** Audio and video only. */
  durationMs?: number;
  /** When it was recorded: the recording's own metadata before the file's dates. */
  recordedAt?: string;
}

export interface ImportArguments {
  event?: MeetingEvent;
  transcriber?: string;
  at?: string;
}

export interface PersonaInput {
  name: string;
  description: string;
  opens?: MeetingPersona["opens"];
  feedback?: string;
}

export interface StartArguments {
  title: string;
  personaId?: string;
  persona?: PersonaInput;
  savePersona: boolean;
  context?: string;
  mode: MeetingTalkMode;
}

export interface MeetingEdit {
  title?: string;
  attendees?: MeetingAttendee[];
  location?: string;
  startedAt?: string;
  /** 0 lets the diarizer count the voices. */
  speakerCount?: number;
}

export interface PlaybackState {
  /** The files are open. Until then a line's time is only a label and there is no player. */
  isReady: boolean;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

/** Plays a meeting's files together. The part that makes sound is native; `play` at the end starts over. */
export interface PlaybackPort {
  state: ReadonlySignal<PlaybackState>;
  load: (paths: readonly string[]) => void;
  play: () => void;
  pause: () => void;
  seek: (ms: number) => void;
  /** The tab is left: silence, and the beginning when it is opened again. */
  stop: () => void;
}

/** Everything that returns a promise rejects with a `MeetingFailure`. */
export interface MeetingsActions {
  /** Asks for this meeting in full (`data.detail`). */
  select: (id: string | undefined) => void;
  markNotesRead: (id: string) => void;
  /** A conversation's notes are on screen: the dock drops its notice. */
  conversationNotesSeen: (id: string) => void;
  search: (query: string) => Promise<MeetingSearchHit[]>;
  transcript: (id: string, runId?: string) => Promise<MeetingSegment[]>;
  calendarEvents: (from: string, to: string) => Promise<{ state: "listed" | "notConnected"; events: CalendarEvent[] }>;
  changeSettings: (part: Partial<MeetingSettings>) => void;

  chooseFiles: () => Promise<string[]>;
  /** Undefined where the page cannot learn them; whoever answers says so. */
  droppedPaths: (files: readonly File[]) => string[] | undefined;
  inspectFile: (path: string) => Promise<ImportFile>;
  importFile: (path: string, options: ImportArguments) => Promise<{ meetingId: string; isDuplicate: boolean }>;

  edit: (id: string, part: MeetingEdit) => Promise<void>;
  retranscribe: (id: string, transcriber: string) => Promise<void>;
  useTranscript: (id: string, runId: string) => Promise<void>;
  summarize: (id: string) => Promise<void>;
  /** Writes the notes only when a named voice left them waiting. Answers the meeting's state after it. */
  summarizeScheduled: (id: string) => Promise<MeetingStatus>;
  nameVoice: (id: string, voice: { runId: string; voice: number; name?: string; isMe: boolean }) => Promise<void>;
  setContext: (id: string, text: string) => Promise<void>;
  /** `base` is the memo the editor opened on, so lines added since are kept. */
  setMemo: (id: string, text: string, base: string | undefined) => Promise<void>;
  addMaterial: (id: string, content: string) => Promise<void>;
  removeMaterial: (id: string, materialId: string) => Promise<void>;
  rereadMaterial: (id: string, materialId: string) => Promise<void>;
  setMaterialText: (id: string, materialId: string, text: string) => Promise<void>;
  setActionDone: (id: string, number: number, isDone: boolean) => Promise<void>;
  removeAction: (id: string, number: number) => Promise<void>;
  /** All to one Pickle. */
  handOff: (id: string, numbers: number[], folder: string | undefined) => Promise<void>;
  linkEvent: (id: string, event: MeetingEvent) => Promise<void>;
  unlinkEvent: (id: string) => Promise<void>;
  startRecording: (id: string) => Promise<void>;
  setAutoRecord: (id: string, isOn: boolean) => Promise<void>;
  prepareBriefing: (id: string) => Promise<void>;
  delete: (id: string) => Promise<void>;
  deleteAudio: (id: string) => Promise<void>;
  excludeSeries: (seriesRef: string, title: string) => Promise<void>;
  startVirtual: (options: StartArguments) => Promise<{ meetingId: string }>;
  continueVirtual: (id: string) => Promise<void>;
  savePersona: (input: PersonaInput, personaId: string | undefined) => Promise<void>;
  deletePersona: (personaId: string) => Promise<void>;
  remember: (talk: RememberedTalk) => void;
  /** Sends the question to the main agent with the meeting's name and id beside it. */
  ask: (meeting: { id: string; title: string }, question: string) => Promise<void>;

  /** Absent where no dock can show a card. */
  openMeetingCard?: (id: string) => void;
  /** The capture's own clock, which stops while paused; undefined when another run records. */
  liveElapsedMs?: (id: string) => number | undefined;
  openPickle: (sessionId: string) => void;
  canOpenPickle: (sessionId: string) => boolean;
  copyText: (text: string) => void;
  openLink: (url: string) => void;
  chooseFolder: () => Promise<string | undefined>;
  folders: { /** False for a folder that is gone. One it does not name is unknown and still offered. */ exist: (folders: string[]) => Promise<Readonly<Record<string, boolean>>>; pin: (folder: string) => void; unpin: (folder: string) => void; reorder: (folders: string[]) => void; removeRecent: (folder: string) => void; forgetFrequent: (folder: string) => void };
}
