/** The mascot's face, color and small motions at a time: `PickyCursorMascotView`, `PickleTargetCursorMascotView`. */
import type { CursorVoiceState } from "@picky/client-core/interaction/voice-machine";
import { MASCOT } from "../pending-tokens";
import { easeInOut, elapsedPart } from "./motion";

export type MascotFace = "normal" | "blink" | "happy" | "wink" | "startled";

export interface MascotLook {
  readonly face: MascotFace;
  readonly scale: number;
  /** Degrees. */
  readonly tilt: number;
  /** How much of a white copy lies over it while Picky thinks. */
  readonly pulse: number;
}

export interface MascotMood {
  readonly cursor: CursorVoiceState;
  readonly isStartled: boolean;
  /** The blink and breath of a mascot at rest (a setting). */
  readonly animatesAtRest: boolean;
  readonly reduceMotion: boolean;
}

const cycle = (now: number, period: number): number => ((now % period) + period) % period;
/** 0 to 2, `speed` radians per second. */
const wave = (now: number, speed: number): number => Math.sin(now * speed) + 1;
const pulseAt = (now: number): number => (wave(now, (2 * Math.PI) / 1.3) / 2) * 0.85;

/** Thirty steps a second are enough for motion this small, and cost half. */
const steady = (now: number): number => Math.floor(now * 30 + 1e-6) / 30;

export function mascotLook({ cursor, isStartled, animatesAtRest, reduceMotion }: MascotMood, clock: number): MascotLook {
  const face = isStartled ? "startled" : "normal";
  if (reduceMotion || (cursor === "idle" && (isStartled || !animatesAtRest))) return { face, scale: 1, tilt: 0, pulse: 0 };
  const now = steady(clock);
  const shown = (other: MascotFace, isOther: boolean): MascotFace => (isStartled ? "startled" : isOther ? other : "normal");
  switch (cursor) {
    case "idle":
      return { face: shown("blink", cycle(now, 5.2) > 4.94), scale: 1, tilt: 0, pulse: 0 };
    case "listening":
      return { face: shown("happy", cycle(now, 1.4) < 0.7), scale: 1 + wave(now, 7) * 0.018, tilt: 0, pulse: 0 };
    case "processing":
      return { face: shown("wink", cycle(now, 1.1) < 0.32), scale: 1.02, tilt: Math.sin(now * 8) * 3, pulse: pulseAt(now) };
    case "responding":
      return { face: shown("happy", cycle(now, 2) < 1.35), scale: 1 + wave(now, 4.6) * 0.012, tilt: 0, pulse: 0 };
  }
}

/** The Pickle that takes the next input stands in for the mascot. It has no faces. */
export function pickleLook({ cursor, isStartled, animatesAtRest, reduceMotion }: MascotMood, clock: number): Omit<MascotLook, "face"> {
  if (reduceMotion || (cursor === "idle" && !animatesAtRest && !isStartled)) return { scale: 1, tilt: isStartled ? -5 : 0, pulse: 0 };
  const now = steady(clock);
  const pulse = cursor === "processing" ? pulseAt(now) : 0;
  if (isStartled) return { scale: 1.05, tilt: -5, pulse };
  switch (cursor) {
    case "idle": return { scale: 1 + wave(now, 2.2) * 0.01, tilt: 0, pulse };
    case "listening": return { scale: 1 + wave(now, 7) * 0.014, tilt: 0, pulse };
    case "processing": return { scale: 1.025, tilt: Math.sin(now * 8) * 2, pulse };
    case "responding": return { scale: 1 + wave(now, 4.6) * 0.01, tilt: 0, pulse };
  }
}

export interface MoodChange {
  readonly cursor: CursorVoiceState;
  readonly before: CursorVoiceState;
  readonly since: number;
}

const channels = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** The mood's color, crossing over from the one before. */
export function moodColor({ cursor, before, since }: MoodChange, now: number): string {
  const [from, to] = [channels(MASCOT.colors[before]), channels(MASCOT.colors[cursor])];
  const part = easeInOut(elapsedPart(now, since, MASCOT.moodSeconds));
  return `rgb(${from.map((value, index) => Math.round(value + (to[index] - value) * part)).join(", ")})`;
}
