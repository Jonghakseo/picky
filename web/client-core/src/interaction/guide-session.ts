/** Guide mode (`PickyGuideSession.swift`): Picky points at one thing, the user does it, and the next step follows. Nothing here acts on the user's desktop. */
import type { Point, Rect } from "./geometry";
import { GUIDE_RING_MARGIN, contains, grown, sameRect } from "./geometry";
import type { AgentAnnotation } from "./interaction-state";
import { presentText } from "./text";

/** `click` and `hover` are done inside the ring; a `step` has no spot, and only Done on the guide pill finishes it. */
export type GuideTargetKind = "click" | "hover" | "step";

export interface GuideTarget {
  readonly annotationID: string;
  readonly kind: GuideTargetKind;
  readonly rect?: Rect;
  readonly label?: string;
}

const KIND_BY_SHAPE: Partial<Record<AgentAnnotation["shape"], GuideTargetKind>> = { target: "click", hover: "hover", step: "step" };

/** A reply asks for one thing; later guide marks in it are ignored. */
export function firstGuideTarget(annotations: readonly AgentAnnotation[]): GuideTarget | undefined {
  for (const { id, shape, rect, label } of annotations) {
    const kind = KIND_BY_SHAPE[shape];
    if (kind === "step") return { annotationID: id, kind, label };
    if (kind && rect) return { annotationID: id, kind, rect, label };
  }
  return undefined;
}

function sameTarget(left: GuideTarget, right: GuideTarget): boolean {
  return left.annotationID === right.annotationID && left.kind === right.kind && left.label === right.label && sameRect(left.rect, right.rect);
}

export interface GuideStepCompletion {
  readonly stepNumber: number;
  readonly kind: GuideTargetKind;
  readonly completedLabel?: string;
  /** The request that started the guide. */
  readonly goal?: string;
  readonly completedLabels: readonly string[];
  /** `confirmed`: the user pressed Done. */
  readonly source: "acted" | "confirmed";
}

export type GuideEndReason = "timedOut" | "stepLimit" | "cancelled" | "userStopped" | "sceneCleared" | "answeredWithoutTarget";

/** The ring may still be up and has to be taken down. */
export function leavesDrawing(reason: GuideEndReason): boolean {
  return reason !== "sceneCleared";
}

export const GUIDE_HOVER_DWELL_SECONDS = 0.6;
export const GUIDE_INACTIVITY_SECONDS = 60;
/** Scrolling, typing or waiting for something can take a while. */
export const GUIDE_STEP_INACTIVITY_SECONDS = 180;
export const GUIDE_MAXIMUM_STEPS = 12;

export type GuideInput =
  | { readonly type: "visibleTargetsChanged"; readonly targets: readonly GuideTarget[]; readonly goal?: string }
  | { readonly type: "leftMouseDown"; readonly point: Point }
  | { readonly type: "pointerMoved"; readonly point: Point }
  | { readonly type: "tick" }
  | { readonly type: "mainCancelled" }
  | { readonly type: "modelAnsweredWithoutTarget" }
  | { readonly type: "userConfirmedDone" }
  | { readonly type: "userStopped" };

export type GuideOutput =
  | { readonly type: "none" }
  | { readonly type: "stepCompleted"; readonly completion: GuideStepCompletion }
  | { readonly type: "ended"; readonly reason: GuideEndReason };

export type GuidePhase =
  | { readonly type: "inactive" }
  | { readonly type: "awaitingUser"; readonly target: GuideTarget }
  /** `completedTargetGone`: the old ring left the screen, so the same id and rectangle now mean a new step. */
  | { readonly type: "awaitingModel"; readonly completed: GuideTarget; readonly completedTargetGone: boolean };

export interface GuideState {
  readonly phase: GuidePhase;
  readonly goal?: string;
  readonly completedLabels: readonly string[];
  readonly completedStepCount: number;
  readonly startedAt?: number;
  readonly inactivityDeadline?: number;
  readonly hoverEnteredAt?: number;
}

export interface GuideTransition {
  readonly state: GuideState;
  readonly output: GuideOutput;
}

export const INITIAL_GUIDE_STATE: GuideState = { phase: { type: "inactive" }, completedLabels: [], completedStepCount: 0 };

/** The target whose click or hover the event sources should watch for. */
export function watchedGuideTarget({ phase }: GuideState): GuideTarget | undefined {
  return phase.type === "awaitingUser" ? phase.target : undefined;
}

/** When the next `tick` can change anything. */
export function nextGuideWakeup({ inactivityDeadline, hoverEnteredAt }: GuideState): number | undefined {
  const dwellEnd = hoverEnteredAt === undefined ? undefined : hoverEnteredAt + GUIDE_HOVER_DWELL_SECONDS;
  if (inactivityDeadline === undefined || dwellEnd === undefined) return inactivityDeadline ?? dwellEnd;
  return Math.min(inactivityDeadline, dwellEnd);
}

function unchanged(state: GuideState): GuideTransition {
  return { state, output: { type: "none" } };
}

function end(reason: GuideEndReason): GuideTransition {
  return { state: INITIAL_GUIDE_STATE, output: { type: "ended", reason } };
}

function show(state: GuideState, target: GuideTarget, now: number): GuideTransition {
  const seconds = target.kind === "step" ? GUIDE_STEP_INACTIVITY_SECONDS : GUIDE_INACTIVITY_SECONDS;
  return unchanged({ ...state, phase: { type: "awaitingUser", target }, inactivityDeadline: now + seconds, hoverEnteredAt: undefined });
}

function complete(state: GuideState, target: GuideTarget, now: number, source: GuideStepCompletion["source"]): GuideTransition {
  const label = presentText(target.label);
  const completedLabels = label === undefined ? state.completedLabels : [...state.completedLabels, label];
  const stepNumber = state.completedStepCount + 1;
  if (stepNumber >= GUIDE_MAXIMUM_STEPS) return end("stepLimit");
  return {
    state: {
      ...state,
      completedLabels,
      completedStepCount: stepNumber,
      phase: { type: "awaitingModel", completed: target, completedTargetGone: false },
      inactivityDeadline: now + GUIDE_INACTIVITY_SECONDS,
      hoverEnteredAt: undefined,
    },
    output: { type: "stepCompleted", completion: { stepNumber, kind: target.kind, completedLabel: target.label, goal: state.goal, completedLabels, source } },
  };
}

function changeTargets(state: GuideState, first: GuideTarget | undefined, goal: string | undefined, now: number): GuideTransition {
  const { phase } = state;
  switch (phase.type) {
    case "inactive":
      return first ? show({ ...INITIAL_GUIDE_STATE, goal, startedAt: now }, first, now) : unchanged(state);
    case "awaitingUser":
      if (!first) return end("sceneCleared");
      return sameTarget(first, phase.target) ? unchanged(state) : show(state, first, now);
    case "awaitingModel": {
      if (!first) return unchanged({ ...state, phase: { ...phase, completedTargetGone: true } });
      const isOldRing = first.annotationID === phase.completed.annotationID && sameRect(first.rect, phase.completed.rect);
      return isOldRing && !phase.completedTargetGone ? unchanged(state) : show(state, first, now);
    }
  }
}

function tick(state: GuideState, now: number): GuideTransition {
  const target = watchedGuideTarget(state);
  if (target?.kind === "hover" && state.hoverEnteredAt !== undefined && now - state.hoverEnteredAt >= GUIDE_HOVER_DWELL_SECONDS) return complete(state, target, now, "acted");
  return state.inactivityDeadline !== undefined && now >= state.inactivityDeadline ? end("timedOut") : unchanged(state);
}

function clickAt(state: GuideState, point: Point, now: number): GuideTransition {
  const target = watchedGuideTarget(state);
  // A click on the ring itself counts, so the area grows by the ring's margin. A click elsewhere is not an answer.
  const isHit = target?.kind === "click" && target.rect && contains(grown(target.rect, GUIDE_RING_MARGIN), point);
  return isHit ? complete(state, target, now, "acted") : unchanged(state);
}

function moveTo(state: GuideState, point: Point, now: number): GuideTransition {
  const target = watchedGuideTarget(state);
  if (target?.kind !== "hover" || !target.rect) return unchanged(state);
  return unchanged({ ...state, hoverEnteredAt: contains(target.rect, point) ? (state.hoverEnteredAt ?? now) : undefined });
}

/** `PickyGuideSessionMachine.apply`. */
export function reduceGuide(state: GuideState, input: GuideInput, now: number): GuideTransition {
  const target = watchedGuideTarget(state);
  switch (input.type) {
    case "visibleTargetsChanged":
      return changeTargets(state, input.targets[0], input.goal, now);
    case "leftMouseDown":
      return clickAt(state, input.point, now);
    case "pointerMoved":
      return moveTo(state, input.point, now);
    case "tick":
      return tick(state, now);
    case "userConfirmedDone":
      return target ? complete(state, target, now, "confirmed") : unchanged(state);
    case "modelAnsweredWithoutTarget":
      return state.phase.type === "awaitingModel" ? end("answeredWithoutTarget") : unchanged(state);
    case "mainCancelled":
    case "userStopped":
      if (state.phase.type === "inactive") return unchanged(state);
      return end(input.type === "mainCancelled" ? "cancelled" : "userStopped");
  }
}

/** The guide pill, up exactly while a guide runs. `emphasized`: Done is the only way on, so it is stressed and explained. */
export interface GuidePill {
  readonly phase: "waiting" | "emphasized" | "checking";
  /** Counted by Picky from 1. While the model looks for the next step it stays on the finished one. */
  readonly stepNumber: number;
}

export function guidePillOf({ phase, completedStepCount }: GuideState): GuidePill | undefined {
  if (phase.type === "inactive") return undefined;
  if (phase.type === "awaitingModel") return { phase: "checking", stepNumber: Math.max(1, completedStepCount) };
  return { phase: phase.target.kind === "step" ? "emphasized" : "waiting", stepNumber: completedStepCount + 1 };
}

function whatWasDone({ source, kind, completedLabel }: GuideStepCompletion): string {
  if (source === "confirmed") return completedLabel === undefined ? "the user pressed Done for the step" : `the user pressed Done for "${completedLabel}"`;
  if (completedLabel === undefined) return "the user finished the highlighted action";
  return `the user ${kind === "hover" ? "pointed at" : "clicked"} "${completedLabel}"`;
}

/** The model's instruction for the next step. English on purpose; the conversation shows a short localized line instead. */
export function guideFollowUpInstruction(completion: GuideStepCompletion): string {
  const steps = completion.completedLabels.map((label) => `"${label}"`).join(", ");
  return (
    `Guided step ${completion.stepNumber} done: ${whatWasDone(completion)}. Original goal: ${completion.goal || "(unknown)"}. ` +
    `Completed steps: ${steps || "(none labeled)"}. ` +
    "Treat the attached new screenshot as the only truth. " +
    "If more is needed, show exactly one next action with one TARGET, HOVER, or STEP tag; " +
    "if the goal is done, reply briefly without a tag."
  );
}
