import { Easing, interpolate } from "remotion";

// Every value on screen is a pure function of time in seconds, so a 30 fps
// draft and a 60 fps final share one timeline. No CSS transitions, no
// Math.random, no Date.

export const ease = {
	/** Entrances: fast start, long settle. */
	out: Easing.bezier(0.16, 1, 0.3, 1),
	/** Camera moves and pointer travel: slow at both ends. */
	inOut: Easing.bezier(0.65, 0, 0.35, 1),
	/** Exits: leave without lingering. */
	in: Easing.bezier(0.7, 0, 0.84, 0),
	/** The logo and the one big moment. */
	drama: Easing.bezier(0.7, 0, 0.3, 1),
} as const;

export type EasingFn = (t: number) => number;

/** `from` to `to` between `start` and `end` seconds, held outside that range. */
export function tween(
	seconds: number,
	start: number,
	end: number,
	from: number,
	to: number,
	easing: EasingFn = ease.out,
): number {
	return interpolate(seconds, [start, end], [from, to], {
		easing,
		extrapolateLeft: "clamp",
		extrapolateRight: "clamp",
	});
}

export type Keyframe<T> = { at: number; value: T; easing?: EasingFn };

/** Walks keyframes in order; each keyframe's easing shapes the move that arrives at it. */
export function track<T extends Record<string, number>>(seconds: number, keyframes: readonly Keyframe<T>[]): T {
	const first = keyframes[0];
	if (!first) throw new Error("track() needs at least one keyframe");
	if (seconds <= first.at) return first.value;
	let previous = first;
	for (const next of keyframes) {
		if (seconds < next.at) {
			const result = {} as Record<string, number>;
			for (const key of Object.keys(next.value)) {
				result[key] = tween(
					seconds,
					previous.at,
					next.at,
					previous.value[key] ?? 0,
					next.value[key] ?? 0,
					next.easing ?? ease.inOut,
				);
			}
			return result as T;
		}
		previous = next;
	}
	return previous.value;
}

/** Seconds for a beat number at the track's tempo. */
export function beats(bpm: number): (beat: number) => number {
	return (beat) => (beat * 60) / bpm;
}
