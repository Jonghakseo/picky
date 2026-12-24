/**
 * Where the companion is and what it says there, frame by frame: the navigation of `BlueCursorView`. `stepCompanion` is a pure
 * step from one time to the next; whoever owns the pointer calls it (the shell, which moves the window, or a page) and passes on
 * what it reports. A display's companion knows its own display only.
 */
import type { OverlayPointer } from "@picky/client-core/voice/overlay-state";
import { mascotAtTarget, mascotBeside } from "../geometry/placement";
import type { Point, Size } from "../geometry/rect";
import { TIMES } from "../pending-tokens";
import { easeOut, elapsedPart, flight, flightAt, FOLLOW_SPRING, LABEL_SPRING, NO_SHAKE, resting, RETURN, returnStep, sampleShake, springToward, springValue, type Flight, type Motion, type ShakeState } from "./motion";

/** What it says when the agent gave no label (English in every language, as on the Mac). */
const PHRASES = ["right here!", "this one!", "over here!", "click this!", "here it is!", "found it!"];

interface Label {
  readonly text: string;
  readonly since: number;
  /** When each character is there, and at the end when the text counts as read. */
  readonly times: readonly number[];
}

export interface CompanionState {
  readonly mode: "following" | "flying" | "pointing" | "returning";
  /** The mascot's centre, from the display's upper left corner. */
  readonly motion: Motion;
  readonly scale: number;
  readonly targetID?: string;
  /** The visit it has just come back from. The machine clears it a moment later; until then it is not a new one. */
  readonly doneID?: string;
  readonly flight?: Flight;
  readonly label?: Label;
  /** It has told that its visit is over and waits for what comes next. */
  readonly isParked: boolean;
  readonly returningSince: number;
  /** Time that the 60 Hz steps of the way back have not used yet. */
  readonly spare: number;
  readonly shake: ShakeState;
  readonly startledUntil: number;
  readonly now: number;
}

export interface CompanionInput {
  /** From the display's upper left corner; the ink's own pointer while the user draws. */
  readonly pointer: Point;
  readonly display: Size;
  readonly target: OverlayPointer | null;
  /** The reply card already says what this visit is about. */
  readonly isNarrated: boolean;
  /** "Smooth cursor follow". */
  readonly trails: boolean;
  readonly reduceMotion: boolean;
  /** Only an idle mascot on the pointer's display can be startled (`canStartle` in visibility.ts). */
  readonly canStartle: boolean;
  /** 0 to 1. */
  readonly random: () => number;
}

export type CompanionReport = { readonly type: "parked" | "returned"; readonly pointerID: string };

export interface CompanionStep {
  readonly state: CompanionState;
  readonly report?: CompanionReport;
}

export function initialCompanion(pointer: Point, now: number): CompanionState {
  return { mode: "following", motion: resting(mascotBeside(pointer)), scale: 1, isParked: false, returningSince: 0, spare: 0, shake: NO_SHAKE, startledUntil: 0, now };
}

function follow(state: CompanionState, { pointer, trails, reduceMotion, canStartle }: CompanionInput, now: number): CompanionState {
  const home = mascotBeside(pointer);
  const motion = trails && !reduceMotion ? springToward(state.motion, home, now - state.now, FOLLOW_SPRING) : resting(home);
  const { state: shake, isStartled } = canStartle ? sampleShake(state.shake, pointer, now, state.startledUntil) : { state: NO_SHAKE, isStartled: false };
  return { ...state, motion, scale: 1, shake, startledUntil: isStartled ? now + TIMES.startled : state.startledUntil, now };
}

function arrive(state: CompanionState, target: OverlayPointer, { isNarrated, reduceMotion, random }: CompanionInput, now: number): CompanionState {
  const text = target.label ?? PHRASES[Math.min(PHRASES.length - 1, Math.floor(random() * PHRASES.length))];
  const characters = [...text];
  let time = now;
  const times = reduceMotion ? [...characters.map(() => now), now] : [now, ...characters.map(() => (time += TIMES.shortestCharacter + random() * (TIMES.longestCharacter - TIMES.shortestCharacter)))];
  return { ...state, mode: "pointing", scale: 1, flight: undefined, motion: resting(state.motion.at), label: { text: isNarrated ? "" : text, since: now, times }, now };
}

function setOut(state: CompanionState, target: OverlayPointer, input: CompanionInput, now: number): CompanionState {
  const to = mascotAtTarget(target.at, input.display);
  const next = { ...state, targetID: target.id, isParked: false, label: undefined, shake: NO_SHAKE, now };
  return input.reduceMotion ? arrive({ ...next, motion: resting(to) }, target, input, now) : { ...next, mode: "flying", flight: flight(state.motion.at, to, now) };
}

function settle(state: CompanionState, now: number): CompanionStep {
  const { targetID } = state;
  const next: CompanionState = { ...state, mode: "following", scale: 1, targetID: undefined, doneID: targetID, flight: undefined, label: undefined, isParked: false, now };
  return targetID === undefined ? { state: next } : { state: next, report: { type: "returned", pointerID: targetID } };
}

function goBack(state: CompanionState, input: CompanionInput, now: number): CompanionStep {
  const home = mascotBeside(input.pointer);
  if (input.reduceMotion) return settle({ ...state, motion: resting(home) }, now);
  return { state: { ...state, mode: "returning", motion: resting(state.motion.at), label: undefined, returningSince: now, spare: 0, now } };
}

function chase(state: CompanionState, { pointer }: CompanionInput, now: number): CompanionStep {
  const home = mascotBeside(pointer);
  let { motion, scale } = state;
  let spare = state.spare + (now - state.now);
  for (; spare >= RETURN.step - 1e-9; spare -= RETURN.step) {
    const step = returnStep(motion, home);
    motion = step.motion;
    scale += (1 - scale) * 0.18;
    if (step.hasLanded) return settle({ ...state, motion }, now);
  }
  if (now - state.returningSince >= RETURN.longest) return settle({ ...state, motion: resting(home) }, now);
  return { state: { ...state, motion, scale, spare, now } };
}

function visitEndsAt({ label }: CompanionState, target: OverlayPointer, reduceMotion: boolean): number {
  return (label?.times.at(-1) ?? 0) + (target.seconds ?? TIMES.pointing) + (reduceMotion ? 0 : TIMES.labelFade);
}

export function stepCompanion(state: CompanionState, input: CompanionInput, now: number): CompanionStep {
  const { target, reduceMotion } = input;
  // A target that went away ends the flight where it is; the mascot trails back to the pointer from there.
  if (!target) return { state: { ...follow(state.mode === "following" ? state : { ...settle(state, state.now).state, motion: resting(state.motion.at) }, input, now), doneID: undefined } };
  if (target.id === state.doneID) return { state: follow(state, input, now) };
  if (target.id !== state.targetID) return { state: setOut(state, target, input, now) };
  if (state.mode === "flying" && state.flight) {
    const { at, scale, isOver } = flightAt(state.flight, now);
    const next = { ...state, motion: resting(at), scale, now };
    return { state: isOver ? arrive(next, target, input, now) : next };
  }
  if (state.mode === "returning") return chase(state, input, now);
  if (state.mode === "pointing" && now >= visitEndsAt(state, target, reduceMotion)) {
    if (target.returnsToCursor) return goBack(state, input, now);
    if (!state.isParked) return { state: { ...state, isParked: true, now }, report: { type: target.parksAtTarget ? "parked" : "returned", pointerID: target.id } };
  }
  return { state: { ...state, now } };
}

export interface LabelLook {
  readonly text: string;
  readonly scale: number;
  readonly opacity: number;
}

/** The label at the spot: it types itself, pops in, and fades before the mascot leaves. */
export function labelLook(state: CompanionState, target: OverlayPointer, reduceMotion: boolean, now: number): LabelLook | undefined {
  const { label, mode } = state;
  if (mode !== "pointing" || !label || label.text === "") return undefined;
  const count = reduceMotion ? label.times.length : label.times.filter((time) => time <= now).length;
  const fadesAt = (label.times.at(-1) ?? 0) + (target.seconds ?? TIMES.pointing);
  const opacity = 1 - easeOut(elapsedPart(now, fadesAt, TIMES.labelFade));
  if (now >= fadesAt && (reduceMotion || opacity <= 0)) return undefined;
  return { text: [...label.text].slice(0, count).join(""), scale: reduceMotion ? 1 : springValue(0.5, 0, 1, now - label.since, LABEL_SPRING).value, opacity: now < fadesAt ? 1 : opacity };
}
