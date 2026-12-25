/** Meetings outside the Hub's page: a conversation's typed turns, the dock's card, and playing a saved recording. */
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { CommandName } from "../page/protocol";
import { readMeeting } from "./meetings";
import { CommandRefusal, Id, Nothing, Text, type Rows } from "./context";

/** What the Host can import (`agentd/src/host/meeting-folders.ts`; a test compares them). A file dialog on Windows knows files by their endings only. */
const IMPORTED = ["m4a", "mp3", "wav", "aac", "caf", "flac", "mp4", "mov", "m4v", "aiff", "aif", "ogg", "opus", "webm", "3gp", "amr", "txt", "md", "srt", "vtt"];
const OnMeeting = z.object({ meetingId: Id });

export const MEETING_SIDE_ROWS: Rows<Extract<CommandName, "meeting.say" | "meeting.inspectFile" | "meeting.chooseFiles" | `meetingDesk.${string}` | `meetingPlayback.${string}`>> = {
  "meeting.say": {
    args: OnMeeting.extend({ text: Text }),
    run: async ({ meetingId, text }, { meetings }) => {
      if (!meetings.say(meetingId, text)) throw new CommandRefusal("notLive", "Nobody would answer: the conversation is paused, not ready, or not on this computer.");
      return null;
    },
  },
  "meeting.chooseFiles": {
    args: Nothing,
    run: async (_args, { shell }) => {
      if (!shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
      return { paths: await shell.chooseFiles({ extensions: IMPORTED, use: "meetingImport" }) };
    },
  },
  "meeting.inspectFile": {
    args: z.object({ path: z.string().min(1).max(4_096).refine(isAbsolute, "the file must be named by an absolute path") }),
    run: ({ path }, { meetings }) => meetings.inspect(path).catch(() => { throw new CommandRefusal("meetingImportInvalid", "This file cannot be read."); }),
  },
  "meetingDesk.openCard": {
    args: OnMeeting.extend({ display: z.string().min(1).max(500).optional(), opensOn: z.string().min(1).max(500).optional() }),
    run: async ({ meetingId, display, opensOn = "" }, { meetings: { desk } }) => {
      desk.openCard(meetingId, display ?? (desk.state.card?.display || opensOn));
      return null;
    },
  },
  "meetingDesk.closeCard": { args: Nothing, run: async (_args, { meetings }) => { meetings.desk.closeCard(); return null; } },
  "meetingDesk.note": { args: OnMeeting.extend({ as: z.enum(["openedFailures", "declined", "dismissed"]) }), run: async ({ meetingId, as }, { meetings }) => { meetings.note(as, meetingId); return null; } },
  "meetingDesk.notesSeen": { args: OnMeeting, run: async ({ meetingId }, { meetings }) => { meetings.desk.notesSeen(meetingId); return null; } },
  "meetingDesk.problem": {
    args: OnMeeting.extend({ text: z.string().min(1).max(2_000) }),
    run: async ({ meetingId, text }, { desktop }) => {
      if (!desktop) throw new CommandRefusal("noShell", "This needs the Picky app.");
      desktop.meetingProblem(meetingId, text);
      return null;
    },
  },
  "meetingPlayback.load": {
    args: OnMeeting,
    run: async ({ meetingId }, { meetings, host }) => {
      // The Host says which files a meeting has: a page cannot have any other opened.
      const { audio } = await readMeeting(host, meetingId);
      await meetings.playback.load(meetingId, audio.map(({ path }) => path));
      return null;
    },
  },
  "meetingPlayback.play": { args: Nothing, run: async (_args, { meetings }) => { meetings.playback.play(); return null; } },
  "meetingPlayback.pause": { args: Nothing, run: async (_args, { meetings }) => { await meetings.playback.pause(); return null; } },
  "meetingPlayback.stop": { args: Nothing, run: async (_args, { meetings }) => { meetings.playback.close(); return null; } },
  "meetingPlayback.seek": { args: z.object({ ms: z.number().finite() }), run: async ({ ms }, { meetings }) => { meetings.playback.seek(ms); return null; } },
};
