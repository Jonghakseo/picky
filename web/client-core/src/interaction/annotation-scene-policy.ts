/**
 * `PickyAnnotationScenePolicy.swift`: whether the screen still shows what a drawing points at. Regions are fractions of the
 * display (0 to 1) with the origin at the top left, like the pixel rows of a fingerprint. Capturing the screen is the shell's work;
 * it hands over a small grayscale copy.
 */
import type { Rect } from "./geometry";
import { standardized } from "./geometry";
import type { AnnotationScenePhase } from "./interaction-state";

export interface SceneDifference {
  /** Share of pixels that changed by 18 or more of 255. */
  readonly globalChangedFraction: number;
  readonly globalMeanDifference: number;
  /** The same inside the regions of the drawings; absent without any. */
  readonly roiChangedFraction?: number;
  readonly roiMeanDifference?: number;
}

export interface SceneObservation {
  readonly type: "matching" | "mismatching" | "indeterminate";
  readonly metrics: SceneDifference;
}

const CHANGED_PIXEL = 18;
const EDGE = 24;
const GRID = 12;
const MIN_CELL_EDGE_CORRESPONDENCE = 0.5;
const MIN_CELL_EDGE_COVERAGE = 0.03;
const MIN_STRUCTURAL_COVERAGE = 0.1;
const RESTORE_FLOOR = 0.35;
const BREAK_FLOOR = 0.2;
/** A whole-frame tone change (a banner turning) is outvoted only by a strongly intact layout. */
const STRUCTURAL_OVERRIDE_FLOOR = 0.65;
const PERIPHERAL_WEIGHT_BOOST = 0.6;

interface Limits {
  readonly changedFraction: number;
  readonly meanDifference: number;
}

const ROI_MATCH: Limits = { changedFraction: 0.08, meanDifference: 7 };
const GLOBAL_MATCH: Limits = { changedFraction: 0.18, meanDifference: 8 };
const ROI_FIRST_REVEAL: Limits = { changedFraction: 0.2, meanDifference: 12 };
const INITIAL_HARD_MISMATCH: Limits = { changedFraction: 0.7, meanDifference: 40 };

/** `lenient` while narrating, `strict` after it, `semantic` for the check after a scroll or an app switch. */
export type SceneInvalidationProfile = "lenient" | "strict" | "semantic";

const MISMATCH: Readonly<Record<SceneInvalidationProfile, { readonly roi: Limits; readonly global: Limits }>> = {
  lenient: { roi: { changedFraction: 0.53, meanDifference: 31 }, global: { changedFraction: 0.47, meanDifference: 25 } },
  strict: { roi: { changedFraction: 0.38, meanDifference: 22 }, global: { changedFraction: 0.4, meanDifference: 20 } },
  semantic: { roi: { changedFraction: 0.08, meanDifference: 7 }, global: { changedFraction: 0.08, meanDifference: 7 } },
};

function reaches(difference: Limits, limits: Limits): boolean {
  return difference.changedFraction >= limits.changedFraction || difference.meanDifference >= limits.meanDifference;
}

function staysWithin(difference: Limits, limits: Limits): boolean {
  return difference.changedFraction <= limits.changedFraction && difference.meanDifference <= limits.meanDifference;
}

/** A small grayscale copy of the screen, rows from the top, and where it has edges (grown by one pixel). */
export interface SceneFingerprint {
  readonly width: number;
  readonly height: number;
  readonly luminance: Uint8Array;
  readonly edges: Uint8Array;
}

export function sceneFingerprint(width: number, height: number, luminance: Uint8Array): SceneFingerprint | undefined {
  if (width <= 0 || height <= 0 || luminance.length !== width * height) return undefined;
  const isEdge = new Uint8Array(luminance.length);
  for (let index = 0; index < luminance.length; index += 1) {
    const right = (index + 1) % width === 0 ? 0 : Math.abs(luminance[index] - luminance[index + 1]);
    const below = index + width >= luminance.length ? 0 : Math.abs(luminance[index] - luminance[index + width]);
    isEdge[index] = right + below >= EDGE ? 1 : 0;
  }
  const edges = isEdge.map((edge, index) => {
    const x = index % width;
    const beside = (x > 0 && isEdge[index - 1]) || (x + 1 < width && isEdge[index + 1]) || isEdge[index - width] || isEdge[index + width];
    return edge || beside ? 1 : 0;
  });
  return { width, height, luminance, edges };
}

/** The cells of a `columns` by `rows` grid that `regions` touch. */
function touchedCells(regions: readonly Rect[], columns: number, rows: number): Set<number> {
  const cells = new Set<number>();
  for (const region of regions) {
    const { x, y, width, height } = standardized(region);
    const [left, right, top, bottom] = [Math.max(x, 0), Math.min(x + width, 1), Math.max(y, 0), Math.min(y + height, 1)];
    if (!(right > left && bottom > top)) continue;
    const span = (from: number, to: number, count: number): [number, number] => {
      const first = Math.max(0, Math.min(count - 1, Math.floor(from * count)));
      return [first, Math.max(first, Math.min(count - 1, Math.ceil(to * count) - 1))];
    };
    const [firstColumn, lastColumn] = span(left, left + (right - left), columns);
    const [firstRow, lastRow] = span(top, top + (bottom - top), rows);
    for (let row = firstRow; row <= lastRow; row += 1) for (let column = firstColumn; column <= lastColumn; column += 1) cells.add(row * columns + column);
  }
  return cells;
}

function difference(baseline: Uint8Array, current: Uint8Array, indexes: Iterable<number>, count: number): Limits {
  if (count === 0) return { changedFraction: 0, meanDifference: 0 };
  let changed = 0;
  let total = 0;
  for (const index of indexes) {
    const delta = Math.abs(baseline[index] - current[index]);
    total += delta;
    if (delta >= CHANGED_PIXEL) changed += 1;
  }
  return { changedFraction: changed / count, meanDifference: total / count };
}

function regionDifference(baseline: SceneFingerprint, current: SceneFingerprint, regions: readonly Rect[]): Limits | undefined {
  const pixels = touchedCells(regions, baseline.width, baseline.height);
  return pixels.size === 0 ? undefined : difference(baseline.luminance, current.luminance, pixels, pixels.size);
}

/** `current` with the pixels under Picky's own windows taken from the baseline, so that opening the dock is no scene change. What covers a drawing's region still counts. */
export function ignoringPickyChrome(current: SceneFingerprint, baseline: SceneFingerprint, chromeRegions: readonly Rect[], annotationRegions: readonly Rect[]): SceneFingerprint {
  const { width, height } = current;
  if (chromeRegions.length === 0 || baseline.width !== width || baseline.height !== height) return current;
  const annotated = touchedCells(annotationRegions, width, height);
  const luminance = current.luminance.slice();
  for (const index of touchedCells(chromeRegions, width, height)) if (!annotated.has(index)) luminance[index] = baseline.luminance[index];
  return sceneFingerprint(width, height, luminance) ?? current;
}

interface Structure {
  readonly stableFraction: number;
  readonly hasEvidence: boolean;
  readonly anchorIsStable: boolean;
  readonly anchorBroke: boolean;
  readonly anchorHasStructure: boolean;
}

/** Cells near the frame count more: chrome identifies a screen better than its content. */
function cellWeight(row: number, column: number, rows: number, columns: number): number {
  if (columns <= 1 || rows <= 1) return 1;
  const [middleX, middleY] = [(columns - 1) / 2, (rows - 1) / 2];
  return 1 + Math.max(Math.abs(column - middleX) / middleX, Math.abs(row - middleY) / middleY) * PERIPHERAL_WEIGHT_BOOST;
}

/** Whether a cell's edges are where they were, or undefined for a flat cell, which says nothing. */
function cellIsStable(baseline: SceneFingerprint, current: SceneFingerprint, row: number, column: number, rows: number, columns: number): boolean | undefined {
  const { width, height } = baseline;
  const start = (at: number, count: number, size: number): number => Math.trunc((at / count) * size);
  const [top, bottom, left, right] = [start(row, rows, height), start(row + 1, rows, height), start(column, columns, width), start(column + 1, columns, width)];
  let either = 0;
  let both = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      either += baseline.edges[index] | current.edges[index];
      both += baseline.edges[index] & current.edges[index];
    }
  }
  const pixels = (bottom - top) * (right - left);
  return either < Math.max(1, Math.trunc(pixels * MIN_CELL_EDGE_COVERAGE)) ? undefined : both / either >= MIN_CELL_EDGE_CORRESPONDENCE;
}

function structureOf(baseline: SceneFingerprint, current: SceneFingerprint, regions: readonly Rect[]): Structure {
  const [columns, rows] = [Math.min(GRID, baseline.width), Math.min(GRID, baseline.height)];
  const anchor = touchedCells(regions, columns, rows);
  const unstable = new Set<number>();
  let anchorHasStructure = false;
  let [stableWeight, structuralWeight, totalWeight] = [0, 0, 0];
  for (let cell = 0; cell < rows * columns; cell += 1) {
    const [row, column] = [Math.floor(cell / columns), cell % columns];
    const isStable = cellIsStable(baseline, current, row, column, rows, columns);
    if (isStable === false) unstable.add(cell);
    if (anchor.has(cell)) {
      anchorHasStructure ||= isStable !== undefined;
      continue;
    }
    const weight = cellWeight(row, column, rows, columns);
    totalWeight += weight;
    if (isStable !== undefined) structuralWeight += weight;
    if (isStable) stableWeight += weight;
  }
  const moved = regions.filter((region) => [...touchedCells([region], columns, rows)].some((cell) => unstable.has(cell)));
  return {
    stableFraction: structuralWeight > 0 ? stableWeight / structuralWeight : 1,
    hasEvidence: totalWeight > 0 && structuralWeight / totalWeight >= MIN_STRUCTURAL_COVERAGE,
    anchorIsStable: moved.length === 0,
    // A little drift at the target is bearable; more means it moved or changed.
    anchorBroke: moved.some((region) => !staysWithin(regionDifference(baseline, current, [region]) ?? { changedFraction: 0, meanDifference: 0 }, ROI_FIRST_REVEAL)),
    anchorHasStructure,
  };
}

export interface SceneEvaluation {
  readonly observation: SceneObservation;
  /** How much of the layout outside the drawings is where it was. Only the strict profile looks. */
  readonly stableFraction?: number;
}

/** Compares the live screen with the captured one. `regions` are the drawings' own. */
export function evaluateScene(baseline: SceneFingerprint, current: SceneFingerprint, regions: readonly Rect[], profile: SceneInvalidationProfile = "strict"): SceneEvaluation {
  if (baseline.width !== current.width || baseline.height !== current.height) {
    const roi = regions.length === 0 ? {} : { roiChangedFraction: 1, roiMeanDifference: 255 };
    return { observation: { type: "mismatching", metrics: { globalChangedFraction: 1, globalMeanDifference: 255, ...roi } } };
  }
  const global = difference(baseline.luminance, current.luminance, baseline.luminance.keys(), baseline.luminance.length);
  const roi = regionDifference(baseline, current, regions);
  const metrics: SceneDifference = {
    globalChangedFraction: global.changedFraction,
    globalMeanDifference: global.meanDifference,
    roiChangedFraction: roi?.changedFraction,
    roiMeanDifference: roi?.meanDifference,
  };
  const observe = (type: SceneObservation["type"], stableFraction?: number): SceneEvaluation => ({ observation: { type, metrics }, stableFraction });
  const roiMismatches = roi !== undefined && reaches(roi, MISMATCH[profile].roi);
  const globalMismatches = reaches(global, MISMATCH[profile].global);
  const roiMatches = roi === undefined || staysWithin(roi, ROI_MATCH);
  const luminanceMatches = roiMatches && staysWithin(global, GLOBAL_MATCH);
  if (roiMismatches || (profile !== "strict" && globalMismatches)) return observe("mismatching");
  if (profile !== "strict") return observe(luminanceMatches ? "matching" : "indeterminate");
  const structure = structureOf(baseline, current, regions);
  return observe(strictVerdict(structure, { hasRegions: regions.length > 0, roiMatches, luminanceMatches, globalMismatches }), structure.stableFraction);
}

/** The layout decides where the brightness alone cannot: a banner that turns around an unchanged target keeps the drawing. */
function strictVerdict(
  structure: Structure,
  tone: { readonly hasRegions: boolean; readonly roiMatches: boolean; readonly luminanceMatches: boolean; readonly globalMismatches: boolean },
): SceneObservation["type"] {
  if (structure.anchorBroke) return "mismatching";
  const targetIsUnchanged = tone.hasRegions && tone.roiMatches && structure.anchorIsStable && structure.anchorHasStructure;
  const required = tone.globalMismatches ? STRUCTURAL_OVERRIDE_FLOOR : RESTORE_FLOOR;
  if (targetIsUnchanged || (structure.hasEvidence && structure.stableFraction >= required && structure.anchorIsStable)) return "matching";
  if (tone.globalMismatches) return "mismatching";
  if (!structure.hasEvidence) return tone.luminanceMatches ? "matching" : "indeterminate";
  return structure.stableFraction < BREAK_FLOOR ? "mismatching" : "indeterminate";
}

/** Only a nearly full-screen change keeps a first reveal back; a video or carousel does not. */
export function isInitialHardMismatch({ globalChangedFraction, globalMeanDifference }: SceneDifference): boolean {
  return reaches({ changedFraction: globalChangedFraction, meanDifference: globalMeanDifference }, INITIAL_HARD_MISMATCH);
}

export function canValidateInitialScene(metrics: SceneDifference): boolean {
  const { roiChangedFraction, roiMeanDifference } = metrics;
  if (roiChangedFraction === undefined || roiMeanDifference === undefined) return false;
  const global = { changedFraction: metrics.globalChangedFraction, meanDifference: metrics.globalMeanDifference };
  return staysWithin(global, GLOBAL_MATCH) && staysWithin({ changedFraction: roiChangedFraction, meanDifference: roiMeanDifference }, ROI_FIRST_REVEAL);
}

/** How many samples in a row agreed. Two are needed before anything on screen changes. */
export interface SceneStability {
  readonly matches: number;
  readonly mismatches: number;
}

export const NO_SCENE_SAMPLES: SceneStability = { matches: 0, mismatches: 0 };
const REQUIRED_SAMPLES = 2;

export type SceneStabilityDecision = "none" | "show" | "suspend";

export function observeSceneStability(
  stability: SceneStability,
  observation: SceneObservation,
  phase: AnnotationScenePhase,
  allowsTolerantRestoration = false,
): { readonly stability: SceneStability; readonly decision: SceneStabilityDecision } {
  const count = (next: SceneStability, counts: boolean, decision: SceneStabilityDecision): ReturnType<typeof observeSceneStability> =>
    counts && Math.max(next.matches, next.mismatches) >= REQUIRED_SAMPLES ? { stability: NO_SCENE_SAMPLES, decision } : { stability: next, decision: "none" };
  const match = { matches: stability.matches + 1, mismatches: 0 };
  const isValidating = phase === "validating";
  switch (observation.type) {
    case "matching":
      return count(match, isValidating || phase === "suspended", "show");
    case "mismatching":
      if (isValidating && !isInitialHardMismatch(observation.metrics)) return { stability: NO_SCENE_SAMPLES, decision: "none" };
      return count({ matches: 0, mismatches: stability.mismatches + 1 }, isValidating || phase === "visible", "suspend");
    case "indeterminate": {
      const tolerates = isValidating || (phase === "suspended" && allowsTolerantRestoration);
      if (!tolerates || !canValidateInitialScene(observation.metrics)) return { stability: NO_SCENE_SAMPLES, decision: "none" };
      return count(match, true, "show");
    }
  }
}

const SUSPENDED_DELAYS = [0.3, 0.6, 1.2, 2.4, 5];

/** Seconds until the next look at the screen, or undefined when nothing is watched. Long-lived drawings are looked at less often. */
export function scenePollingDelay(phase: AnnotationScenePhase, elapsed: number, retry: number, pendingVisualConfirmation = false): number | undefined {
  if (phase === "inactive") return undefined;
  if (phase === "validating" || pendingVisualConfirmation) return 0.3;
  if (phase === "suspended") return SUSPENDED_DELAYS[Math.min(Math.max(retry, 0), SUSPENDED_DELAYS.length - 1)];
  if (elapsed < 5) return 0.5;
  return elapsed < 30 ? 1 : 1.5;
}
