import type { FC } from "react";
import type { Lang } from "../lib/design";
import { ease, type Keyframe } from "../lib/motion";
import { cam, type Cam, type Shot, type Spot } from "./screen";
import { BAR, BEAT, at, cue, snap, type FilmId } from "./timing";

// What every film's spec is made of. A film's own file (film-a.ts ...) holds its shots, camera,
// and anything it draws itself; spec.ts picks the film.

/** What a scene the film draws itself gets: seconds from the segment's start, its length, the language. */
export type SceneProps = { t: number; length: number; lang: Lang };

/** A stretch of screen between two cuts. Times inside it are seconds from `from`. */
export type Segment = {
	from: number;
	to: number;
	shots?: readonly Shot[];
	camera: readonly Keyframe<Cam>[];
	/** The user's pointer tip in desktop points; it never moves while Picky works. */
	pointer?: readonly Keyframe<{ x: number; y: number }>[];
	/** How dark the screen is kept (bars 2 to 5 lay it under the words). */
	dim?: number;
	/** Light on one thing, the rest pressed dark (the Vault notices). */
	spots?: readonly Spot[];
	/** How fast the camera keeps pushing through a hold (Screen's default 0.004). */
	push?: number;
	/** A scene the film draws itself in place of a screen (B's phone), in frame pixels. */
	scene?: FC<SceneProps>;
	/** Something the film draws over the screen for this stretch (not on the desktop), in frame pixels. */
	over?: FC<SceneProps>;
};

export type Sound = readonly [at: number, name: string, volume?: number];

export type FilmSpec = {
	/** Bars 2 to 5, under the chores. */
	backdrop: Segment;
	/** Bars 6 to 8: what the user says or presses. */
	mine: Segment & {
		/** The shortcut's keys: held from `from` to `to`, or with `taps` each struck once at its own time. */
		keys?: { caps: readonly string[]; from: number; to: number; taps?: readonly number[] };
		say?: { from: number; to: number };
		/** When what the user presses is pressed: its amber name lights then. Without a `pointer` of the film's own, a large pointer lands on the name. */
		press?: number;
	};
	/** Bars 23 and 24: the screen the title returns over, dark again. */
	closing: Segment;
	/** Bars 9 to 22, each cut a whip. */
	segments: readonly Segment[];
	/** Bar 14 of B: a second thing the user says, on its cue. */
	sayMore?: { from: number; to: number; out: number };
	/** When each chore is checked, in seconds; Infinity leaves a row open. */
	checks: readonly number[];
	sounds: readonly Sound[];
};

export const b = (beats: number) => beats * BEAT;

// Bars 2 to 5: the screen lies dark and turned away under the chores; from the fold on bar 5
// it comes forward into the framing bar 6 opens on.
export const backdropCamera: readonly Keyframe<Cam>[] = [
	{ at: 0, value: cam(960, 560, 0.74, 1, 1290, 600) },
	{ at: at(5) - at(2), value: cam(950, 550, 0.77, 1, 1280, 590), easing: ease.out },
	{ at: at(6) - at(2), value: cam(960, 540, 0.8, 1, 1240, 520), easing: ease.inOut },
];

/** Bars 23 and 24: the last screen, dark and turned away again, under the returning title. */
export const closing = (from: number, shots?: readonly Shot[]): Segment => ({
	from,
	to: at(25),
	shots,
	dim: 0.72,
	camera: [
		{ at: 0, value: cam(900, 520, 0.86, 1, 1330, 560) },
		{ at: at(25) - from, value: cam(920, 520, 0.8, 1, 1330, 560), easing: ease.out },
	],
});
export const point = (x: number, y: number) => ({ x, y });

// A film with no screens yet: an empty panel stands where they will go, cut on each line.
const panels: readonly Cam[] = [
	cam(960, 540, 0.82, 0.9, 1240, 540),
	cam(1100, 480, 1.05, 0.45, 1200, 520),
	cam(820, 600, 1.15, 0.25, 1180, 520),
	cam(1040, 520, 0.95, 0.6, 1220, 540),
	cam(900, 460, 1.2, 0.15, 1180, 500),
];

export function placeholder(film: FilmId, lang: Lang, checkAt: (id: string, bars: number) => number, checks: readonly [string, number][]): FilmSpec {
	const lines = ["dock", "more", "phone", "report", "record", "notes", "handoff", "ci", "review", "style", "meanwhile"];
	const starts = lines
		.map((id) => {
			try {
				return cue(film, lang, id).start;
			} catch {
				return undefined;
			}
		})
		.filter((start): start is number => start !== undefined && start >= at(9));
	const cuts = [at(9), ...starts.filter((start) => start > at(9))].sort((x, y) => x - y);
	const ret = cue(film, lang, "end").start;
	const segments = cuts.map((from, index): Segment => {
		const to = cuts[index + 1] ?? ret;
		const view = panels[index % panels.length] as Cam;
		return {
			from,
			to,
			camera: [
				{ at: 0, value: view },
				{ at: to - from, value: { ...view, zoom: view.zoom * 1.06, x: view.x + 30 }, easing: ease.out },
			],
		};
	});
	const press = at(6, 2);
	const more = film === "b" ? cue("b", lang, "say-more").start : undefined;
	return {
		backdrop: {
			from: at(2),
			to: at(6),
			dim: 0.4,
			camera: backdropCamera,
		},
		mine: {
			from: at(6),
			to: at(9),
			camera: [
				{ at: 0, value: cam(960, 540, 0.8, 1, 1240, 520) },
				{ at: at(8) - at(6), value: cam(900, 500, 0.9, 0.9, 1240, 520), easing: ease.out },
				{ at: at(9) - at(6), value: cam(1200, 420, 1.2, 0.45, 1180, 470), easing: ease.in },
			],
			...(film === "b" ? { say: { from: at(6, 1), to: at(6, 1) + 2.0 } } : { press }),
		},
		segments,
		closing: closing(ret),
		...(more === undefined
			? {}
			: { sayMore: { from: snap(more) + b(0.5), to: snap(more) + b(0.5) + 2.2, out: cue("b", lang, "phone").start - 0.3 } }),
		checks: checks.map(([id, bars]) => checkAt(id, bars)),
		sounds: [
			...(film === "b" ? ([[at(6, 1), "typing", 0.35]] as Sound[]) : ([[press, "press", 0.6]] as Sound[])),
			...cuts.slice(1).map((when): Sound => [when, "whip", 0.35]),
		],
	};
}

export const after = (film: FilmId, lang: Lang) => (id: string, bars: number) => snap(cue(film, lang, id).start + bars * BAR);
