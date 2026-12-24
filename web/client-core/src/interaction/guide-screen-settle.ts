/** `PickyGuideScreenSettleTracker`: when the screen after a guide step may be captured. A click often starts a load, so it waits until the screen changed and went still. */
import type { SceneDifference } from "./annotation-scene-policy";

/** Most clicks show their effect within it. */
const MINIMUM_WAIT_SECONDS = 1;
/** Capture by then whatever moves: a playing video never settles. */
const MAXIMUM_WAIT_SECONDS = 4;
const STILL_SECONDS = 0.8;
/** With no change at all, a load may still start late. */
const NO_CHANGE_GRACE_SECONDS = 2;
/** Between two samples. */
export const GUIDE_SETTLE_SAMPLE_SECONDS = 0.3;

export interface GuideSettleState {
  readonly sawChange: boolean;
  readonly stillSince?: number;
  readonly lastElapsed: number;
}

export const INITIAL_GUIDE_SETTLE_STATE: GuideSettleState = { sawChange: false, lastElapsed: 0 };

/** One sample, `elapsed` seconds after the step: how it differs from the screen at the step and from the sample before. */
export function observeGuideSettle(
  state: GuideSettleState,
  sample: { readonly elapsed: number; readonly fromBaseline: SceneDifference; readonly fromPrevious: SceneDifference },
): { readonly state: GuideSettleState; readonly isSettled: boolean } {
  const { elapsed, fromBaseline, fromPrevious } = sample;
  const sawChange = state.sawChange || fromBaseline.globalChangedFraction >= 0.004 || fromBaseline.globalMeanDifference >= 0.8;
  const isQuiet = fromPrevious.globalChangedFraction < 0.002 && fromPrevious.globalMeanDifference < 0.4;
  const stillSince = isQuiet ? (state.stillSince ?? state.lastElapsed) : undefined;
  const isStill = elapsed >= MINIMUM_WAIT_SECONDS && stillSince !== undefined && elapsed - stillSince >= STILL_SECONDS;
  const isSettled = elapsed >= MAXIMUM_WAIT_SECONDS || (isStill && (sawChange || elapsed >= NO_CHANGE_GRACE_SECONDS));
  return { state: { sawChange, stillSince, lastElapsed: elapsed }, isSettled };
}
