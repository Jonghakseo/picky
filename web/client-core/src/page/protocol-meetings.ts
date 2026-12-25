/**
 * Meetings outside the Hub's page: what is recorded or talked about on this computer, the dock's row and the card, and playing a saved
 * recording. `protocol.ts` joins it to the rest. Types only.
 */

export interface MeetingLiveLine {
  id: string;
  /** Absent where neither track was loud enough to tell. */
  speaker?: "me" | "them";
  text: string;
  /** False while the words may still change. */
  isFinal: boolean;
  atMs?: number;
}

/** A recording (`health`) or a conversation (`floor`) of this computer. */
export interface LiveMeeting {
  meetingId: string;
  /** Whole seconds of recording, without the pauses. */
  elapsed: number;
  lines: MeetingLiveLine[];
  /** `unavailable`: no live words. The recording goes on. */
  health: "listening" | "stalled" | "silent" | "unavailable";
  floor?: "preparing" | "listening" | "waitingForKey" | "thinking" | "speaking";
  /** The user did not hear the last answer. */
  failure?: "reply" | "voice";
}
export interface MeetingLiveState {
  /** The helper is there: this computer records for the Host. */
  canRecord: boolean;
  live: LiveMeeting | null;
  /** How far Groq got before its share ran out, by meeting. */
  groqFinishedMs: Record<string, number>;
  /** A call another app is in, while the user wants to be asked. Its card and its no are kept under `call:<id>`. */
  call: { id: string; appName: string } | null;
}

/** What every display's dock and card agree on. It begins anew with client-core. */
export interface MeetingDeskState {
  /** Seen recording or on the way to their first notes: only these come back when they are ready or failed. */
  observed: string[];
  /** Conversations continued after they had notes, until their new notes were seen. */
  continued: string[];
  openedFailures: string[];
  /** Planned meetings the recording does not move to. */
  declined: string[];
  /** Planned meetings whose row was closed. */
  dismissed: string[];
  /** One card, on the display it was opened from. */
  card: { meetingId: string; display: string } | null;
}

export interface MeetingPlaybackState {
  /** The meeting whose files are open or being opened. */
  meetingId: string | null;
  isReady: boolean;
  isPlaying: boolean;
  positionMs: number;
  /** Of the longest track. */
  durationMs: number;
}

export interface MeetingSideTopicStates {
  meetingLive: MeetingLiveState;
  meetingDesk: MeetingDeskState;
  meetingPlayback: MeetingPlaybackState;
}

/** A file of this computer that may become a meeting. */
export interface InspectedFile {
  path: string;
  name: string;
  bytes: number;
  /** Absent for a text, and for a recording nothing here can open. */
  durationMs?: number;
  /** Absent for a text. */
  recordedAt?: string;
}

type Done = null;
type OnMeeting<Extra = unknown> = { meetingId: string } & Extra;

export interface MeetingSideCommands {
  /** A typed turn of a conversation. Refused with `notLive` where nobody would answer: it is paused, not ready, or on another computer. */
  "meeting.say": { args: OnMeeting<{ text: string }>; result: Done };
  /** The system's dialog, for recordings and transcripts. Empty when the user closed it. Refused with `noShell`. */
  "meeting.chooseFiles": { args: Record<string, never>; result: { paths: string[] } };
  /** `path` is a file the user chose. */
  "meeting.inspectFile": { args: { path: string }; result: InspectedFile };
  /**
   * `display` is a dock's own: it opens the card there, or moves it there from another display. The Hub gives `opensOn` instead, where the
   * card opens while none is open; an open one stays on its display, also for another meeting. With neither the first dock takes it.
   */
  "meetingDesk.openCard": { args: OnMeeting<{ display?: string; opensOn?: string }>; result: Done };
  "meetingDesk.closeCard": { args: Record<string, never>; result: Done };
  "meetingDesk.note": { args: OnMeeting<{ as: "openedFailures" | "declined" | "dismissed" }>; result: Done };
  /** The Hub showed the finished notes of a conversation. */
  "meetingDesk.notesSeen": { args: OnMeeting; result: Done };
  /** A silent notice outside the card, which may not be on screen; each takes the last one's place. Refused with `noShell`. */
  "meetingDesk.problem": { args: OnMeeting<{ text: string }>; result: Done };
  /** Opens the meeting's own files. The same ones again keep their position. */
  "meetingPlayback.load": { args: OnMeeting; result: Done };
  /** At the end it starts over. */
  "meetingPlayback.play": { args: Record<string, never>; result: Done };
  "meetingPlayback.pause": { args: Record<string, never>; result: Done };
  /** The page has left the recording: its files close, and it starts at the beginning when it is opened again. */
  "meetingPlayback.stop": { args: Record<string, never>; result: Done };
  "meetingPlayback.seek": { args: { ms: number }; result: Done };
}
