/** Loudness of the tracks, and "me or them" from it: `PickyMeetingAudio`, `PickyMeetingLevelEnvelope`, `PickyMeetingSpeakerAttribution`. */
import type { MeetingMix, TrackSpeaker } from "./types";

export const FRAME_SECONDS = 0.1;
const FLOOR_DB = -100;
/** Both tracks below this are room noise. */
const SILENCE_DB = -50;
/** The microphone hears the others through the speakers, so it has to beat them by more than this, and a tie is theirs. */
const DOMINANCE_DB = 6;

export const powerDB = (meanSquare: number): number => Math.max(FLOOR_DB, 10 * Math.log10(Math.max(meanSquare, 1e-10)));

/** Undefined when the track has no audio there. */
export function levelBetween(track: readonly number[] | undefined, startSeconds: number, endSeconds: number): number | undefined {
  if (!track) return undefined;
  const first = Math.max(0, Math.floor(startSeconds / FRAME_SECONDS));
  const frames = track.slice(first, Math.max(first + 1, Math.ceil(endSeconds / FRAME_SECONDS)));
  return frames.length === 0 ? undefined : powerDB(frames.reduce((sum, frame) => sum + frame, 0) / frames.length);
}

export function louderSpeaker(systemDB: number | undefined, micDB: number | undefined): TrackSpeaker | undefined {
  if (Math.max(systemDB ?? FLOOR_DB, micDB ?? FLOOR_DB) < SILENCE_DB) return undefined;
  if (micDB === undefined) return "them";
  return systemDB === undefined || micDB - systemDB > DOMINANCE_DB ? "me" : "them";
}

export function speakerBetween(tracks: MeetingMix["tracks"], startMs: number, endMs: number): TrackSpeaker | undefined {
  const level = (track: readonly number[] | undefined) => levelBetween(track, startMs / 1_000, endMs / 1_000);
  return louderSpeaker(level(tracks.system), level(tracks.mic));
}
