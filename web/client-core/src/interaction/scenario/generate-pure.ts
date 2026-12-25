/** Random inputs for the pure rules around the machines, and their answers written for a comparison with Swift. */
import type { PickyAnnotationOverlayRequest } from "@src/protocol";
import { basePalette, PLAIN_STYLE, visualStyle } from "../annotation-palette";
import { evaluateScene, ignoringPickyChrome, NO_SCENE_SAMPLES, observeSceneStability, sceneFingerprint, scenePollingDelay } from "../annotation-scene-policy";
import type { SceneDifference, SceneObservation } from "../annotation-scene-policy";
import { checkRepeatedReply, promptBubbleDisplayText, resolveCursorVoiceState } from "../cursor-voice-policy";
import type { SpokenReplyRecord } from "../cursor-voice-policy";
import type { Rect } from "../geometry";
import { guideFollowUpInstruction, guidePillOf, INITIAL_GUIDE_STATE, leavesDrawing, nextGuideWakeup, reduceGuide } from "../guide-session";
import type { GuideInput, GuideTarget } from "../guide-session";
import { INITIAL_GUIDE_SETTLE_STATE, observeGuideSettle } from "../guide-screen-settle";
import { normalizedReplyKind } from "../interaction-event";
import type { AnnotationScenePhase } from "../interaction-state";
import { characterWeight, narrationWeight } from "../narration-pace";
import { replaceTextStyle } from "../replace-text-style";
import { sanitizedTextForSpeech } from "../speech-text";
import { written } from "./canonical";
import { clock } from "./player";
import { Random } from "./random";

/** `input` is one line for the Swift harness; `answers` are what TypeScript says. */
export interface PureCase {
  readonly input: Record<string, unknown>;
  readonly answers: readonly string[];
}

const PIECES = [
  "*", "**", "***", "_", "__", "~", "~~", "~~~", "`", "``", "[", "]", "(", ")", "](", "![", "](https://a.io)", '](u "t")', "\\", "\\*", "&amp;", "&#44;", "&#x1F600;", "&nope;", "<b>", "</b>", "<https://x.y>",
  "<a href='*'>", "<", ">", " ", " ", " ", "\n", "\n\n", "a", "b1", "한글", "漢", "かな", "é", "e\u0301", "👩‍💻", "。", "，", "!", "?", ".", ":", "£", "“", "”", "…", "\u00A0", "\u0085", "\u200B", "\t",
  "/usr/bin", "~/a/b", "../x", "https://e.io/a?b=1", "www.e.io", "（", "）", "|", "| a | b |", "|---|:-:|", "# ", "- ", "1. ", "> ", "[x] ", "---", "```", "~~~~", "3", "½", "에서", "에",
];

export function textCase(seed: number): PureCase {
  const random = new Random(seed);
  const texts = random.times(20, () => random.times(1 + random.below(14), () => random.pick(PIECES)).join(""));
  const answers = texts.map((text) => written({ spoken: sanitizedTextForSpeech(text), weight: narrationWeight(text), prompt: promptBubbleDisplayText({ type: "recognized", text }) }));
  return { input: { machine: "text", texts }, answers };
}

/** The weight of every character of the Basic Multilingual Plane that both Unicode versions know, and samples above it. */
export function weightCase(codes: readonly number[]): PureCase {
  return { input: { machine: "weight", codes }, answers: [written(codes.map((code) => characterWeight(String.fromCodePoint(code))))] };
}

/** All 256 answers of the cursor's policy. */
export function policyCase(): PureCase {
  const answers = (["idle", "listening", "processing", "responding"] as const).flatMap((machineState) =>
    Array.from({ length: 64 }, (_, bits) =>
      resolveCursorVoiceState({
        machineState,
        isCapturingVoiceInput: (bits & 1) !== 0,
        isFinalizingTranscript: (bits & 2) !== 0,
        hasPendingAgentResponse: (bits & 4) !== 0,
        isCoordinatorSpeaking: (bits & 8) !== 0,
        isWaitingForCursorResponse: (bits & 16) !== 0,
        isShowingProgressiveResponse: (bits & 32) !== 0,
      }),
    ),
  );
  return { input: { machine: "policy" }, answers };
}

const GUIDE_INPUTS = ["visibleTargetsChanged", "visibleTargetsChanged", "leftMouseDown", "leftMouseDown", "pointerMoved", "tick", "tick", "userConfirmedDone", "modelAnsweredWithoutTarget", "mainCancelled", "userStopped"] as const;

export function guideCase(seed: number): PureCase {
  const random = new Random(seed);
  let state = INITIAL_GUIDE_STATE;
  let at = 0;
  const steps: unknown[] = [];
  const answers = random.times(60, () => {
    at += random.pick([0, 0.2, 0.4, 0.6, 1, 10, 61]);
    // The endings are rarer than the steps, so that a guide can reach its limit of 12.
    const drawn = random.pick(GUIDE_INPUTS);
    const type = (drawn === "mainCancelled" || drawn === "userStopped" || drawn === "modelAnsweredWithoutTarget") && random.chance(0.8) ? "userConfirmedDone" : drawn;
    const target = (): GuideTarget => {
      const kind = random.pick(["click", "hover", "step"] as const);
      const rect = kind === "step" ? undefined : { x: random.below(3) * 50, y: 0, width: 40, height: 20 };
      return { annotationID: `t${random.below(3)}`, kind, rect, label: random.pick([undefined, "", " Send ", "보내기"]) };
    };
    const targets = random.times(random.pick([0, 1, 1, 1, 2]), target);
    const point = { x: random.below(180) - 10, y: random.below(40) - 10 };
    const goal = random.pick([undefined, "", "메일 보내기"]);
    steps.push({ at, type, goal, point: [point.x, point.y], targets: targets.map(({ rect, ...rest }) => ({ ...rest, rect: rect && flat(rect) })) });
    const transition = reduceGuide(state, { type, targets, goal, point } as GuideInput, clock(at));
    ({ state } = transition);
    const { output } = transition;
    const extra = output.type === "ended" ? { leavesDrawing: leavesDrawing(output.reason) } : output.type === "stepCompleted" ? { instruction: guideFollowUpInstruction(output.completion) } : {};
    const { phase, completedLabels, completedStepCount, startedAt } = state;
    return written({ output: { ...output, ...extra }, phase, goal: state.goal, completedLabels, completedStepCount, startedAt, nextWakeup: nextGuideWakeup(state), pill: guidePillOf(state) });
  });
  return { input: { machine: "guide", steps }, answers };
}

function flat({ x, y, width, height }: Rect): number[] {
  return [x, y, width, height];
}

export function settleCase(seed: number): PureCase {
  const random = new Random(seed);
  let state = INITIAL_GUIDE_SETTLE_STATE;
  let elapsed = 0;
  const difference = (still: boolean): SceneDifference =>
    still ? { globalChangedFraction: random.pick([0, 0.001]), globalMeanDifference: random.pick([0, 0.3]) } : { globalChangedFraction: random.pick([0, 0.002, 0.004, 0.2]), globalMeanDifference: random.pick([0, 0.4, 0.8, 9]) };
  const samples: unknown[] = [];
  const answers = random.times(16, () => {
    elapsed += random.pick([0.3, 0.3, 0.31, 0.5]);
    const sample = { elapsed, fromBaseline: difference(random.chance(0.6)), fromPrevious: difference(random.chance(0.75)) };
    samples.push(sample);
    const result = observeGuideSettle(state, sample);
    ({ state } = result);
    return written({ settled: result.isSettled, sawChange: state.sawChange });
  });
  return { input: { machine: "settle", samples }, answers };
}

export function stabilityCase(seed: number): PureCase {
  const random = new Random(seed);
  let stability = NO_SCENE_SAMPLES;
  const samples: unknown[] = [];
  const answers = random.times(40, () => {
    const metrics: SceneDifference = {
      globalChangedFraction: random.pick([0.1, 0.18, 0.5, 0.7]),
      globalMeanDifference: random.pick([1, 8, 39, 40]),
      roiChangedFraction: random.pick([undefined, 0.1, 0.2, 0.3]),
      roiMeanDifference: random.pick([undefined, 5, 12, 13]),
    };
    const type = random.pick(["matching", "matching", "mismatching", "mismatching", "indeterminate"] as const);
    const phase = random.pick<AnnotationScenePhase>(["inactive", "validating", "visible", "suspended"]);
    const [tolerant, pending, elapsed, retry] = [random.chance(0.5), random.chance(0.3), random.pick([0, 5, 29, 30, 99]), random.below(8) - 1];
    samples.push({ type, metrics, phase, tolerant, pending, elapsed, retry });
    const result = observeSceneStability(stability, { type, metrics } satisfies SceneObservation, phase, tolerant);
    ({ stability } = result);
    return written({ decision: result.decision, ...stability, delay: scenePollingDelay(phase, elapsed, retry, pending) });
  });
  return { input: { machine: "stability", samples }, answers };
}

/** A made-up screen: a flat ground, blocks on it, and a second look at it that keeps, shifts, recolors or replaces parts. */
export function sceneCase(seed: number): PureCase {
  const random = new Random(seed);
  const [width, height] = [random.pick([8, 24, 48]), random.pick([10, 16, 30])];
  const block = (pixels: number[], shade: number): void => {
    const [left, top, right, bottom] = [random.below(width), random.below(height), random.below(width) + 3, random.below(height) + 3];
    for (let y = top; y < Math.min(bottom, height); y += 1) for (let x = left; x < Math.min(right, width); x += 1) pixels[y * width + x] = (x + y) % 5 === 0 ? 255 - shade : shade;
  };
  const baseline = Array<number>(width * height).fill(random.below(256));
  for (let index = 0; index < random.below(9); index += 1) block(baseline, random.below(256));
  const tone = random.pick([0, 0, 4, 12, 25, 60]);
  const current = baseline.map((value) => Math.min(255, value + (random.chance(0.8) ? tone : random.below(8))));
  for (let index = 0; index < random.below(4); index += 1) block(current, random.below(256));
  const regions = random.times(random.below(3), () => ({ x: random.next() * 1.2 - 0.1, y: random.next(), width: random.next() * 0.4 - 0.05, height: random.next() * 0.4 }));
  const chrome = random.times(random.below(2), () => ({ x: random.next() * 0.8, y: random.next() * 0.8, width: 0.3, height: 0.5 }));
  const image = (luminance: number[]): NonNullable<ReturnType<typeof sceneFingerprint>> => sceneFingerprint(width, height, Uint8Array.from(luminance)) as NonNullable<ReturnType<typeof sceneFingerprint>>;
  const seen = ignoringPickyChrome(image(current), image(baseline), chrome, regions);
  const answers = (["lenient", "strict", "semantic"] as const).map((profile) => written({ ...evaluateScene(image(baseline), seen, regions, profile) }));
  const input = { machine: "scene", baseline: { width, height, luminance: baseline }, current: { width, height, luminance: current }, regions: regions.map(flat), chrome: chrome.map(flat) };
  return { input, answers };
}

export function repeatCase(seed: number): PureCase {
  const random = new Random(seed);
  let last: SpokenReplyRecord | undefined;
  let at = 0;
  const replies: unknown[] = [];
  const answers = random.times(20, () => {
    at += random.pick([0, 0.3, 0.9, 1, 1.1]);
    const reply = { contextID: random.pick(["a", "a", "b"]), replyKind: random.pick(["main", "main", "error"]), sessionID: random.pick([undefined, undefined, "s"]), text: random.pick(["x", "x", "y"]) };
    replies.push({ ...reply, at });
    const check = checkRepeatedReply(last, { ...reply, replyKind: normalizedReplyKind(reply.replyKind) }, clock(at));
    ({ last } = check);
    return written(check.isRepeat);
  });
  return { input: { machine: "repeat", replies }, answers };
}

type Requested = PickyAnnotationOverlayRequest["annotations"][number];

/** Drawings on a made-up screenshot, some of them half off it, with and without a color the turn already has. */
export function paletteCase(seed: number): PureCase {
  const random = new Random(seed);
  const [width, height] = [random.pick([1, 5, 64]), random.pick([1, 4, 36])];
  const shades = random.times(3, () => [random.below(256), random.below(256), random.below(256)]);
  const rgb = random.times(width * height, (index) => shades[Math.floor((index % width) / 9 + index / width / 7) % 3].map((part) => Math.min(255, part + random.below(6)))).flat();
  const size = { width: random.pick([800, 1280]), height: random.pick([450, 720]) };
  const at = (limit: number): number => Math.round((random.next() * 1.2 - 0.1) * limit * 4) / 4;
  const point = () => ({ x: at(size.width), y: at(size.height) });
  const annotations = random.times(1 + random.below(3), (index): Requested => {
    const id = `d${index}`;
    const shape = random.pick(["rect", "target", "hover", "line", "path", "step"] as const);
    if (shape === "line") return { id, shape, x1: at(size.width), y1: at(size.height), x2: at(size.width), y2: at(size.height) } as Requested;
    if (shape === "path") {
      const commands = random.times(1 + random.below(4), (step) => {
        const type = step === 0 ? "move" : random.pick(["line", "cubic"] as const);
        return { type, ...point(), ...(type === "cubic" ? { c1x: at(size.width), c1y: at(size.height), c2x: at(size.width), c2y: at(size.height) } : {}) };
      });
      return { id, shape, commands } as Requested;
    }
    return { id, shape, ...(shape === "step" ? {} : { ...point(), w: random.below(400), h: random.below(200) }) } as Requested;
  });
  const preferred = random.pick([undefined, "actionBlue", "signalYellow"] as const);
  const grid = { width, height, rgb: Uint8Array.from(rgb) };
  const base = basePalette(annotations, size, grid);
  const palette = preferred ?? base;
  const styles = Object.fromEntries(annotations.map((annotation) => [annotation.id, palette ? visualStyle(annotation, size, grid, palette) : PLAIN_STYLE]));
  return { input: { machine: "palette", width, height, rgb, size: [size.width, size.height], annotations, preferred }, answers: [written({ base, styles })] };
}

/** Lines of made-up letters on a button or a page, looked at through a box that may cut into them. */
export function replaceTextCase(seed: number): PureCase {
  const random = new Random(seed);
  const scale = random.pick([1, 1.5, 2]);
  const [width, height] = [60 + random.below(120), 24 + random.below(70)];
  const color = (): number[] => [random.below(256), random.below(256), random.below(256)];
  const [page, ground] = [color(), color()];
  const ink = random.chance(0.15) ? ground.map((part) => Math.min(255, part + random.below(12))) : color();
  const button = random.chance(0.5) ? { left: random.below(12), right: width - random.below(12) } : { left: 0, right: width };
  const pixels = Array.from({ length: width * height }, (_, index) => (index % width >= button.left && index % width < button.right ? ground : page));
  const [first, pitch, letter] = [4 + random.below(8), 10 + random.below(24), 3 + random.below(16)];
  const [textLeft, textRight, stroke] = [button.left + 6 + random.below(12), button.right - 6 - random.below(12), 1 + random.below(4)];
  const isLatin = random.chance(0.5);
  for (let top = first; top + letter < height - 3; top += pitch) {
    for (let x = textLeft; x < textRight; x += stroke + 1 + random.below(4)) {
      const from = isLatin && random.chance(0.8) ? top + Math.floor(letter / 3) : top;
      for (let y = from; y < top + letter; y += 1) {
        for (let wide = 0; wide < stroke && x + wide < textRight; wide += 1) pixels[y * width + x + wide] = wide === 0 && random.chance(0.5) ? ground.map((part, index) => (part + ink[index]) >> 1) : ink;
      }
    }
    if (random.chance(0.4)) break;
  }
  const origin = { x: random.below(300), y: random.below(300) / 2 };
  const box = { x: origin.x + (button.left + 1 + random.below(5)) / scale, y: origin.y + random.below(3) / scale, width: random.chance(0.03) ? 0.5 : (button.right - button.left - 2 - random.below(9)) / scale, height: (height - random.below(5)) / scale };
  const rgba = pixels.flatMap((pixel) => [...pixel, 255]);
  const style = replaceTextStyle({ width, height, scale, origin, rgba: Uint8Array.from(rgba) }, box);
  return { input: { machine: "replaceText", width, height, scale, origin: [origin.x, origin.y], rgba, box: flat(box) }, answers: [written({ style })] };
}
