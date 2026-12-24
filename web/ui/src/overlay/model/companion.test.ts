import { describe, expect, it } from "vitest";
import type { OverlayPointer } from "@picky/client-core/voice/overlay-state";
import { pointer as target } from "../testing/drawings";
import { mascotBeside } from "../geometry/placement";
import type { Point } from "../geometry/rect";
import { initialCompanion, labelLook, stepCompanion, type CompanionInput, type CompanionReport, type CompanionState } from "./companion";
import { FADES } from "../pending-tokens";
import { fadeOpacity, NO_SHAKE, sampleShake } from "./motion";
import { mascotLook, moodColor, pickleLook, type MascotMood } from "./mascot";

const FRAME = 1 / 60;
const INPUT: CompanionInput = { pointer: { x: 100, y: 100 }, display: { width: 1440, height: 900 }, target: null, isNarrated: false, trails: true, reduceMotion: false, canStartle: false, random: () => 0.5 };

interface Frame { readonly now: number; readonly state: CompanionState; readonly report?: CompanionReport }

/** Steps one companion, with what the machine would do about its reports left to the test. */
function run(state: CompanionState, seconds: number, input: (now: number) => Partial<CompanionInput>, step = FRAME): Frame[] {
  const frames: Frame[] = [];
  for (let now = state.now + step; now <= state.now + seconds + 1e-9; now += step) {
    const next = stepCompanion(frames.at(-1)?.state ?? state, { ...INPUT, ...input(now) }, now);
    frames.push({ now, ...next });
  }
  return frames;
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

describe("following the pointer", () => {
  // parity: P15-019, P15-030
  it("starts beside the pointer, trails it with a small overshoot, and settles", () => {
    const start = initialCompanion({ x: 100, y: 100 }, 0);
    expect(start.motion.at).toEqual({ x: 130, y: 120 });
    const frames = run(start, 1, () => ({ pointer: { x: 500, y: 100 } }));
    expect(frames[1].state.motion.at.x).toBeLessThan(300);
    expect(Math.max(...frames.map(({ state }) => state.motion.at.x))).toBeGreaterThan(535);
    expect(frames.at(-1)?.state.motion.at.x).toBeCloseTo(530, 0);
  });

  // parity: P15-020
  it("takes the same way at any frame rate", () => {
    const at = (step: number): Point => run(initialCompanion({ x: 0, y: 0 }, 0), 0.2, () => ({ pointer: { x: 300, y: 80 } }), step).at(-1)!.state.motion.at;
    expect(distance(at(0.01), at(0.05))).toBeLessThan(1e-6);
  });

  // parity: P15-019, P15-041
  it.each([{ trails: false }, { reduceMotion: true }])("locks to the pointer with %o", (change) => {
    const { state } = stepCompanion(initialCompanion({ x: 0, y: 0 }, 0), { ...INPUT, ...change, pointer: { x: 640, y: 480 } }, FRAME);
    expect(state.motion.at).toEqual({ x: 670, y: 500 });
  });
});

describe("a visit to a spot", () => {
  const visit = (changes: Partial<OverlayPointer> = {}, input: Partial<CompanionInput> = {}, seconds = 6): Frame[] => {
    let shown: OverlayPointer | null = target(changes);
    const frames: Frame[] = [];
    let state = initialCompanion(INPUT.pointer, 0);
    for (let now = FRAME; now < seconds; now += FRAME) {
      const next = stepCompanion(state, { ...INPUT, ...input, target: shown }, now);
      frames.push({ now, ...next });
      state = next.state;
      // The machine clears it a moment after the report.
      if (frames.length > 3 && frames[frames.length - 4].report?.type === "returned") shown = null;
    }
    return frames;
  };

  // parity: P15-054, P15-055, P15-057, P15-058
  it("arcs above the straight way, swells halfway, and is not moved by the pointer", () => {
    const frames = visit({}, {}).filter(({ state }) => state.mode === "flying");
    const middle = frames[Math.floor(frames.length / 2)].state;
    const straight = 120 + ((middle.motion.at.x - 130) / (708 - 130)) * (412 - 120);
    expect(straight - middle.motion.at.y).toBeGreaterThan(30);
    expect(middle.scale).toBeCloseTo(1.3, 2);
    const wandering = run(initialCompanion(INPUT.pointer, 0), 0.5, (now) => ({ target: target({}), pointer: { x: now * 900, y: 5 } }));
    expect(distance(wandering.at(-1)!.state.motion.at, frames[wandering.length - 1].state.motion.at)).toBeLessThan(1e-6);
  });

  // parity: P15-060, P15-062, P15-064
  it("types the label in 30 to 60 ms a letter, pops it in, holds it for its time and fades it", () => {
    const frames = visit();
    const landed = frames.find(({ state }) => state.mode === "pointing")!;
    const looks = frames.filter(({ now }) => now >= landed.now).map(({ now, state }) => ({ now: now - landed.now, look: labelLook(state, target({}), false, now) }));
    expect(looks[0].look).toMatchObject({ text: "H", scale: 0.5, opacity: 1 });
    expect(looks.find(({ look }) => look?.text === "Here")!.now).toBeCloseTo(3 * 0.045, 1);
    expect(Math.max(...looks.map(({ look }) => look?.scale ?? 0))).toBeGreaterThan(1);
    // Four letters, one second, then 0.15 s.
    expect(looks.find(({ look }) => look && look.opacity < 1)!.now).toBeCloseTo(4 * 0.045 + 1, 1);
    expect(looks.findLast(({ look }) => look)!.now).toBeCloseTo(4 * 0.045 + 1.15, 1);
  });

  // parity: P15-066, P15-064
  it("springs back to where the pointer is now, and tells when it is there", () => {
    let state = initialCompanion(INPUT.pointer, 0);
    let returned = 0;
    for (let now = FRAME; now < 6 && returned === 0; now += FRAME) {
      const pointer = now < 2 ? INPUT.pointer : { x: 900, y: 700 };
      const next = stepCompanion(state, { ...INPUT, pointer, target: target({}) }, now);
      state = next.state;
      if (next.report) {
        expect(next.report).toEqual({ type: "returned", pointerID: "p" });
        returned = now;
      }
    }
    expect(returned).toBeGreaterThan(2);
    expect(state.motion.at).toEqual(mascotBeside({ x: 900, y: 700 }));
    // The same target, still up for a frame, is not a new visit.
    expect(stepCompanion(state, { ...INPUT, pointer: { x: 900, y: 700 }, target: target({}) }, returned + FRAME).state.mode).toBe("following");
  });

  // parity: P15-064, P15-065, P13-177
  it("goes on to a queued spot from where it is, or parks until the turn ends and then flies back", () => {
    const hop = visit({ returnsToCursor: false });
    expect(hop.filter(({ report }) => report).map(({ report }) => report)).toEqual([{ type: "returned", pointerID: "p" }]);
    const parked = visit({ returnsToCursor: false, parksAtTarget: true }, {}, 8);
    expect(parked.flatMap(({ report }) => report ?? [])).toEqual([{ type: "parked", pointerID: "p" }]);
    const last = parked.at(-1)!;
    expect(last.state).toMatchObject({ mode: "pointing", isParked: true });
    const next = stepCompanion(last.state, { ...INPUT, target: target({ returnsToCursor: true }) }, last.now + FRAME);
    expect(next.state.mode).toBe("returning");
    const second = stepCompanion(last.state, { ...INPUT, target: target({ id: "q", at: { x: 50, y: 50 } }) }, last.now + FRAME);
    expect(second.state).toMatchObject({ mode: "flying", targetID: "q", flight: { from: last.state.motion.at } });
  });

  // parity: P15-067
  it("drops the flight when the target is cleared, and reports nothing", () => {
    const flying = run(initialCompanion(INPUT.pointer, 0), 0.3, () => ({ target: target({}) }));
    const cleared = run(flying.at(-1)!.state, 1, () => ({}));
    expect(cleared.every(({ state, report }) => state.mode === "following" && !report && state.label === undefined)).toBe(true);
    expect(distance(cleared[0].state.motion.at, flying.at(-1)!.state.motion.at)).toBeLessThan(60);
    expect(distance(cleared.at(-1)!.state.motion.at, { x: 130, y: 120 })).toBeLessThan(1);
  });

  // parity: P15-068, P16-067
  it("jumps there and back with Reduce Motion, with the whole label and no fade", () => {
    const { state } = stepCompanion(initialCompanion(INPUT.pointer, 0), { ...INPUT, reduceMotion: true, target: target({}) }, 0.1);
    expect(state).toMatchObject({ mode: "pointing", motion: { at: { x: 708, y: 412 } } });
    expect(labelLook(state, target({}), true, 0.1)).toEqual({ text: "Here", scale: 1, opacity: 1 });
    expect(labelLook(state, target({}), true, 1.1)).toBeUndefined();
    const back = stepCompanion(state, { ...INPUT, reduceMotion: true, target: target({}) }, 1.11);
    expect(back).toMatchObject({ state: { mode: "following", motion: { at: { x: 130, y: 120 } } }, report: { type: "returned" } });
  });

  // parity: P15-061, P15-063
  it("says a phrase of its own without a label, and nothing while the reply card tells", () => {
    const own = visit({ label: undefined }, {}, 2).at(-1)!;
    expect(labelLook(own.state, target({}), false, own.now)?.text).toBe("click this!".slice(0, labelLook(own.state, target({}), false, own.now)!.text.length));
    const told = visit({}, { isNarrated: true }, 2).at(-1)!;
    expect(told.state.mode).toBe("pointing");
    expect(labelLook(told.state, target({}), false, told.now)).toBeUndefined();
  });

  // parity: P15-069
  it("flies at once when a target is already there", () => {
    expect(stepCompanion(initialCompanion(INPUT.pointer, 0), { ...INPUT, target: target({}) }, FRAME).state.mode).toBe("flying");
  });
});

describe("shaking the pointer", () => {
  /** 20 px a frame, turning every 6 frames. */
  const shake = (seconds: number, { step = 20, quietUntil = 0, from = NO_SHAKE, start = 0 } = {}) => {
    let [state, x] = [from, 500];
    const startled: number[] = [];
    for (let index = 0; index <= seconds * 60; index += 1) {
      if (index > 0) x += Math.floor(index / 6) % 2 === 0 ? step : -step;
      const next = sampleShake(state, { x, y: 300 }, start + index * FRAME, quietUntil);
      state = next.state;
      if (next.isStartled) startled.push(index * FRAME);
    }
    return { state, startled };
  };

  // parity: P15-047, P15-048, P15-049
  it("startles after two seconds, once, not when slow or while startled, and starts over after a pause", () => {
    const { startled } = shake(2.5);
    expect(startled).toHaveLength(1);
    expect(startled[0]).toBeGreaterThanOrEqual(2);
    expect(shake(4, { step: 5 }).startled).toEqual([]);
    expect(shake(2.5, { quietUntil: Number.POSITIVE_INFINITY }).startled).toEqual([]);
    const paused = sampleShake(shake(1.5).state, { x: 500, y: 300 }, 3, 0).state;
    expect(shake(1, { from: paused, start: 3 + FRAME }).startled).toEqual([]);
  });

  // parity: P15-049, P15-052
  it("shows it for 1.35 s, and only an idle mascot minds", () => {
    const shaking = (canStartle: boolean) => run(initialCompanion({ x: 500, y: 300 }, 0), 2.4, (now) => ({ canStartle, pointer: { x: 500 + (Math.floor(now * 10) % 2 === 0 ? 1 : -1) * (((now * 60) % 6) * 20 - 60), y: 300 } })).at(-1)!;
    const { state } = shaking(true);
    expect(state.startledUntil).toBeGreaterThan(state.now);
    expect(state.startledUntil - state.now).toBeLessThanOrEqual(1.35);
    expect(shaking(false).state.startledUntil).toBe(0);
  });
});

describe("the mascot's face", () => {
  const mood = (changes: Partial<MascotMood> = {}): MascotMood => ({ cursor: "idle", isStartled: false, animatesAtRest: true, reduceMotion: false, ...changes });
  const over = (seconds: number, one: MascotMood) => Array.from({ length: seconds * 100 }, (_, index) => mascotLook(one, index / 100));
  const share = (seconds: number, one: MascotMood, face: string): number => over(seconds, one).filter((look) => look.face === face).length / (seconds * 100);

  // parity: P15-036, P15-037, P15-038, P15-039
  it("blinks, listens, thinks and answers in its rhythm", () => {
    expect(share(52, mood(), "blink")).toBeCloseTo(0.26 / 5.2, 2);
    expect(share(14, mood({ cursor: "listening" }), "happy")).toBeCloseTo(0.5, 1);
    expect(share(11, mood({ cursor: "processing" }), "wink")).toBeCloseTo(0.32 / 1.1, 1);
    expect(share(20, mood({ cursor: "responding" }), "happy")).toBeCloseTo(1.35 / 2, 1);
    const range = (one: MascotMood, key: "scale" | "tilt" | "pulse"): number[] => [Math.min(...over(20, one).map((look) => look[key])), Math.max(...over(20, one).map((look) => look[key]))];
    expect(range(mood({ cursor: "listening" }), "scale").map((value) => Number(value.toFixed(3)))).toEqual([1, 1.036]);
    expect(range(mood({ cursor: "responding" }), "scale").map((value) => Number(value.toFixed(3)))).toEqual([1, 1.024]);
    expect(range(mood({ cursor: "processing" }), "tilt").map((value) => Number(value.toFixed(1)))).toEqual([-3, 3]);
    expect(range(mood({ cursor: "processing" }), "pulse").map((value) => Number(value.toFixed(2)))).toEqual([0, 0.85]);
  });

  // parity: P15-040
  it("moves at most 30 times a second", () => {
    const looks = Array.from({ length: 240 }, (_, index) => mascotLook(mood({ cursor: "processing" }), index / 240).tilt);
    expect(new Set(looks).size).toBeLessThanOrEqual(31);
  });

  // parity: P15-041
  it("holds still with Reduce Motion, but still looks startled", () => {
    expect(mascotLook(mood({ cursor: "processing", reduceMotion: true }), 0.1)).toEqual({ face: "normal", scale: 1, tilt: 0, pulse: 0 });
    expect(mascotLook(mood({ isStartled: true, reduceMotion: true }), 0.1).face).toBe("startled");
    expect(mascotLook(mood({ animatesAtRest: false }), 5.1).face).toBe("normal");
  });

  // parity: P15-043, P15-053
  it("moves the armed Pickle a little, and tilts it when startled", () => {
    expect(pickleLook(mood({ isStartled: true }), 1)).toEqual({ scale: 1.05, tilt: -5, pulse: 0 });
    expect(pickleLook(mood({ cursor: "processing" }), 0.1).scale).toBe(1.025);
    const breath = Array.from({ length: 1000 }, (_, index) => pickleLook(mood(), index / 100).scale);
    expect([Math.min(...breath), Math.max(...breath)].map((value) => Number(value.toFixed(3)))).toEqual([1, 1.02]);
  });

  // parity: P15-035
  it("crosses over to the mood's color in 0.45 s", () => {
    const change = { cursor: "processing", before: "idle", since: 10 } as const;
    expect([10, 10.225, 10.45].map((now) => moodColor(change, now))).toEqual(["rgb(51, 128, 255)", "rgb(153, 153, 146)", "rgb(255, 178, 36)"]);
  });
});

describe("coming and going", () => {
  // parity: P15-013, P15-107, P15-187, P16-046, P16-047
  it("fades each surface in its own time, turns back halfway, and jumps with Reduce Motion", () => {
    const leaving = { isShown: false, since: 10, from: 1 };
    expect([10, 10.2, 10.4].map((now) => fadeOpacity(leaving, FADES.overlay, now, false))).toEqual([1, 0.75, 0].map((value) => expect.closeTo(value, 6)));
    expect(fadeOpacity({ isShown: true, since: 10, from: 0 }, FADES.stopPill, 10, false)).toBe(1);
    expect(fadeOpacity({ isShown: true, since: 10.2, from: 0.75 }, FADES.captureBorder, 10.2, false)).toBe(0.75);
    expect(fadeOpacity({ isShown: true, since: 10, from: 0 }, FADES.guidePill, 10.15, false)).toBeCloseTo(1, 6);
    expect(fadeOpacity(leaving, FADES.guidePill, 10, true)).toBe(0);
  });
});
