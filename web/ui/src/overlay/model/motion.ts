/**
 * How the companion moves: `PickyPointerMotionPolicy`, the flights of `BlueCursorView`, and the shake detector. Every function takes
 * the time, so a test can step it and the shell can run it at any frame rate. Seconds and CSS pixels.
 */
import type { Point } from "../geometry/rect";
import { clamp } from "../geometry/rect";

export const easeOut = (t: number): number => 1 - (1 - t) ** 2;
export const easeIn = (t: number): number => t * t;
export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/** How far something that started at `since` and takes `seconds` has come, 0 to 1. */
export function elapsedPart(now: number, since: number, seconds: number): number {
  return seconds <= 0 ? 1 : clamp((now - since) / seconds, 0, 1);
}

export interface Fade {
  readonly isShown: boolean;
  readonly since: number;
  /** The opacity when it turned: something shown again while it fades out goes on from there. */
  readonly from: number;
}

/** What a window or layer is drawn with; it can leave when a hidden one has reached 0. */
export function fadeOpacity({ isShown, since, from }: Fade, seconds: { readonly in: number; readonly out: number }, now: number, reduceMotion: boolean): number {
  const target = isShown ? 1 : 0;
  const part = reduceMotion ? 1 : elapsedPart(now, since, isShown ? seconds.in : seconds.out);
  return from + (target - from) * (isShown ? easeOut(part) : easeIn(part));
}

export interface Motion {
  readonly at: Point;
  readonly velocity: Point;
}

export const resting = (at: Point): Motion => ({ at, velocity: { x: 0, y: 0 } });

/** SwiftUI's `.spring(response:dampingFraction:)`. */
export interface Spring {
  readonly response: number;
  readonly damping: number;
}

export const FOLLOW_SPRING: Spring = { response: 0.3, damping: 0.65 };
export const LABEL_SPRING: Spring = { response: 0.4, damping: 0.6 };

/** The exact solution of an underdamped spring after `seconds`, so the path does not depend on the frame rate. */
export function springValue(value: number, velocity: number, target: number, seconds: number, { response, damping }: Spring): { value: number; velocity: number } {
  const omega = (2 * Math.PI) / response;
  const decay = damping * omega;
  const frequency = omega * Math.sqrt(1 - damping * damping);
  const offset = value - target;
  const swing = (velocity + decay * offset) / frequency;
  const [cos, sin, fade] = [Math.cos(frequency * seconds), Math.sin(frequency * seconds), Math.exp(-decay * seconds)];
  return {
    value: target + fade * (offset * cos + swing * sin),
    velocity: fade * ((swing * frequency - decay * offset) * cos - (offset * frequency + decay * swing) * sin),
  };
}

export function springToward({ at, velocity }: Motion, target: Point, seconds: number, spring: Spring): Motion {
  const x = springValue(at.x, velocity.x, target.x, seconds, spring);
  const y = springValue(at.y, velocity.y, target.y, seconds, spring);
  return { at: { x: x.value, y: y.value }, velocity: { x: x.velocity, y: y.velocity } };
}

export interface FlightPace {
  readonly pixelsPerSecond: number;
  readonly shortest: number;
  readonly longest: number;
}

export const STANDARD_PACE: FlightPace = { pixelsPerSecond: 800, shortest: 0.35, longest: 1.4 };

export function flightSeconds(distance: number, { pixelsPerSecond, shortest, longest }: FlightPace = STANDARD_PACE): number {
  return clamp(distance / pixelsPerSecond, shortest, longest);
}

export interface Flight {
  readonly from: Point;
  readonly to: Point;
  readonly since: number;
  readonly seconds: number;
}

export function flight(from: Point, to: Point, since: number, pace?: FlightPace): Flight {
  return { from, to, since, seconds: flightSeconds(Math.hypot(to.x - from.x, to.y - from.y), pace) };
}

/** An arc that rises above the straight way, slow at both ends; the mascot swells to 1.3 times its size halfway. */
export function flightAt({ from, to, since, seconds }: Flight, now: number): { readonly at: Point; readonly scale: number; readonly isOver: boolean } {
  const part = elapsedPart(now, since, seconds);
  if (part >= 1) return { at: to, scale: 1, isOver: true };
  const t = easeInOutCubic(part);
  const rise = Math.min(Math.hypot(to.x - from.x, to.y - from.y) * 0.2, 80);
  const control = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - rise };
  const along = (axis: "x" | "y"): number => (1 - t) ** 2 * from[axis] + 2 * (1 - t) * t * control[axis] + t * t * to[axis];
  return { at: { x: along("x"), y: along("y") }, scale: 1 + Math.sin(part * Math.PI) * 0.3, isOver: false };
}

/** The way back: a spring that chases the pointer where it is now. `BlueCursorView.animateSpringChaseToLiveCursor`. */
export const RETURN = { stiffness: 220, damping: 25, closeEnough: 0.5, longest: 1.5, step: 1 / 60 } as const;

/** One 60 Hz step, as the Mac integrates it. */
export function returnStep({ at, velocity }: Motion, target: Point): { readonly motion: Motion; readonly hasLanded: boolean } {
  const { stiffness, damping, step, closeEnough } = RETURN;
  const [dx, dy] = [target.x - at.x, target.y - at.y];
  const next = { x: velocity.x + (stiffness * dx - damping * velocity.x) * step, y: velocity.y + (stiffness * dy - damping * velocity.y) * step };
  const hasLanded = Math.hypot(dx, dy) < closeEnough && Math.hypot(next.x, next.y) < closeEnough;
  return { motion: hasLanded ? resting(target) : { at: { x: at.x + next.x * step, y: at.y + next.y * step }, velocity: next }, hasLanded };
}

/** `PickyCursorShakeDetector`: two seconds of quick movement from side to side. */
export const SHAKE = { seconds: 2, minimumSpeed: 720, minimumStep: 5.5, turns: 8, longestGap: 0.25, shortestTurn: 0.08, sampleInterval: 1 / 60 } as const;

export interface ShakeState {
  readonly last?: { readonly at: Point; readonly time: number };
  readonly since?: number;
  readonly activeAt: number;
  readonly direction: number;
  readonly turnedAt: number;
  readonly turns: number;
}

export const NO_SHAKE: ShakeState = { activeAt: 0, direction: 0, turnedAt: 0, turns: 0 };

/** `quietUntil`: no new startle while one shows. */
export function sampleShake(state: ShakeState, at: Point, time: number, quietUntil: number): { readonly state: ShakeState; readonly isStartled: boolean } {
  const last = { at, time };
  if (!state.last) return { state: { ...state, last }, isStartled: false };
  const [dx, dy] = [at.x - state.last.at.x, at.y - state.last.at.y];
  const step = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
  const speed = Math.hypot(dx, dy) / Math.max(time - state.last.time, SHAKE.sampleInterval);
  if (speed < SHAKE.minimumSpeed || Math.abs(step) < SHAKE.minimumStep) {
    const hasPaused = state.since !== undefined && time - Math.max(state.activeAt, state.since) > SHAKE.longestGap;
    return { state: hasPaused ? { ...NO_SHAKE, last } : { ...state, last }, isStartled: false };
  }
  const restarts = state.since === undefined || time - state.activeAt > SHAKE.longestGap;
  const run = restarts ? { ...NO_SHAKE, since: time } : { ...state, since: state.since ?? time };
  const direction = step > 0 ? 1 : -1;
  const hasTurned = run.direction !== 0 && direction !== run.direction && time - run.turnedAt > SHAKE.shortestTurn;
  const turns = run.turns + (hasTurned ? 1 : 0);
  if (time - run.since >= SHAKE.seconds && turns >= SHAKE.turns && time >= quietUntil) return { state: { ...NO_SHAKE, last }, isStartled: true };
  return { state: { ...run, last, direction, activeAt: time, turns, turnedAt: hasTurned ? time : run.turnedAt }, isStartled: false };
}
