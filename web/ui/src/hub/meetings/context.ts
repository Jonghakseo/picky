/** What every part of the page works with: the data, the commands that say when they fail, and what the page has open. */
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { DocumentKind } from "./model/documents";
import type { Briefing } from "./model/list";
import type { ImportFile, MeetingDetail, MeetingFailure, MeetingsActions, MeetingsData, MeetingSearchHit, MeetingSummary, PlaybackPort } from "./types";

export type DetailTab = "notes" | "transcript" | "info";

/** Where a search hit or a link leads: the run (or the shown one), the line, and the words to mark. */
export interface TranscriptFocus {
  runId?: string;
  startMs: number;
  query: string;
}

/** Commands that mark a button while they run. They are the page's, not a meeting's: one at a time of each. */
export type BusyKey =
  | "importing" | "retry" | "delete" | "deleteAudio" | "retranscribe" | "useTranscript" | "event" | "time" | "attendees" | "location" | "speakers" | "start" | "context" | "memo" | "materials"
  | "rename" | "voiceName" | "briefing" | "continueVirtual";

export interface Search {
  text: string;
  setText: (text: string) => void;
  phase: "idle" | "loading" | "done" | "failed";
  hits: readonly MeetingSearchHit[];
}

export interface MeetingsContext {
  data: MeetingsData;
  actions: MeetingsActions;
  playback: PlaybackPort;
  /** The page is on screen: clocks run. */
  isActive: boolean;
  /** Under 710 points: a narrow list, and a detail that stacks. */
  isCompact: boolean;
  busy: ReadonlySet<BusyKey>;
  /** Runs one command. A refusal shows above the list. Answers whether it went through, for an editor that keeps its words when not. */
  attempt: (key: BusyKey | undefined, work: () => Promise<unknown>) => Promise<boolean>;
  selected: MeetingSummary | undefined;
  detail: MeetingDetail | undefined;
  briefingFor: (meeting: MeetingSummary) => Briefing;
  search: Search;
  select: (id: string) => void;
  openHit: (hit: MeetingSearchHit) => void;
  /** Opens the meeting with its title in a field. */
  rename: (id: string) => void;
}

/** What the page remembers of the selected meeting, and what its buttons do beyond one command. */
export interface SelectedMeeting {
  meeting: MeetingSummary;
  detail: MeetingDetail | undefined;
  tab: DetailTab;
  setTab: (tab: DetailTab) => void;
  focus: TranscriptFocus | undefined;
  focusTaken: () => void;
  isRenaming: boolean;
  setRenaming: (isRenaming: boolean) => void;
  /** Undefined until the page asked. */
  isCalendarConnected: boolean | undefined;
  areDocumentsOpen: boolean;
  setDocumentsOpen: (isOpen: boolean) => void;
  offer: DocumentKind | undefined;
  /** The notes are, or are about to be, written again with a speaker's name. */
  isRewriting: boolean;
  summarizeAgain: () => void;
  retry: (step: "summarize" | "retranscribe") => void;
  saveDocument: (kind: "context" | "memo", text: string, base?: string) => Promise<boolean>;
  nameVoice: (runId: string, voice: number, name: string | undefined, isMe: boolean) => void;
  leftTranscript: () => void;
  setSpeakerCount: (count: number) => void;
  ask: (question: string) => Promise<boolean>;
  handOff: (only?: number) => void | Promise<void>;
  /** The sheet waits to hear which folders are still there. */
  isHandOffOpening: boolean;
  editTime: (start?: number) => void;
  editAttendees: () => void;
  editLocation: () => void;
  linkEvent: () => void;
  connectGoogle: () => void;
  openBriefing: () => void;
  confirmDelete: () => void;
  confirmDeleteAudio: () => void;
}

export const MeetingsContext = createContext<MeetingsContext | undefined>(undefined);
export const useMeetings = (): MeetingsContext => useContext(MeetingsContext)!;
export const SelectedContext = createContext<SelectedMeeting | undefined>(undefined);
export const useSelected = (): SelectedMeeting => useContext(SelectedContext)!;
export type { ImportFile, MeetingFailure };
