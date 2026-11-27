import type { Lang } from "../lib/design";
import { ease, type Keyframe } from "../lib/motion";
import { cam, type Cam, type Shot } from "./screen";
import { BAR, BEAT, at, cue, snap, type FilmId } from "./timing";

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
};

export type Sound = readonly [at: number, name: string, volume?: number];

export type FilmSpec = {
	/** Bars 2 to 5, under the chores. */
	backdrop: Segment;
	/** Bars 6 to 8: what the user says or presses. */
	mine: Segment & { keys?: { caps: readonly string[]; from: number; to: number }; say?: { from: number; to: number }; press?: number };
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

const b = (beats: number) => beats * BEAT;

// Bars 2 to 5: the screen lies dark and turned away under the chores; from the fold on bar 5
// it comes forward into the framing bar 6 opens on.
const backdropCamera: readonly Keyframe<Cam>[] = [
	{ at: 0, value: cam(960, 560, 0.74, 1, 1290, 600) },
	{ at: at(5) - at(2), value: cam(950, 550, 0.77, 1, 1280, 590), easing: ease.out },
	{ at: at(6) - at(2), value: cam(960, 540, 0.8, 1, 1240, 520), easing: ease.inOut },
];

/** Bars 23 and 24: the last screen, dark and turned away again, under the returning title. */
const closing = (from: number, shots?: readonly Shot[]): Segment => ({
	from,
	to: at(25),
	shots,
	dim: 0.72,
	camera: [
		{ at: 0, value: cam(900, 520, 0.86, 1, 1330, 560) },
		{ at: at(25) - from, value: cam(920, 520, 0.8, 1, 1330, 560), easing: ease.out },
	],
});
const point = (x: number, y: number) => ({ x, y });

// Desktop points in the A shots (3840x2160 at 2x): notes on the left (0 to 681), Chrome on
// the right (681 to 1920). The real shoot keeps this layout, so these numbers hold.
const A = {
	chrome: point(1300, 500),
	card: point(1766, 112), // the Vault notice in the upper right; its ‘사용 취소’ is at (1724, 142)
	login: point(1300, 470),
	otp: point(1300, 450),
	home: point(1300, 470),
	list: point(1250, 470),
	form: point(1240, 520), // 용도 and 제출처
	issued: point(1180, 460),
	downloads: point(1690, 260),
	bubble: point(665, 690), // Picky's answer beside the pointer
	memo: point(430, 175),
	// The pointer tip, up and left of Picky's mark that rides with it. In the stand-in `idle`
	// the pointer was still over Chrome; from `working` on it rests on the notes.
	pointerChrome: point(882, 172),
	pointerNotes: point(445, 641),
};

function filmA(lang: Lang): FilmSpec {
	const login = cue("a", lang, "login").start;
	const code = cue("a", lang, "code").start;
	const form = cue("a", lang, "form").start;
	const meanwhile = cue("a", lang, "meanwhile").start;
	const ret = cue("a", lang, "end").start;
	const say = at(6, 1);
	const release = at(7, 2);
	const move = at(7, 3);
	return {
		backdrop: {
			from: at(2),
			to: at(6),
			shots: [{ at: 0, src: "idle" }],
			dim: 0.66,
			camera: backdropCamera,
			pointer: [{ at: 0, value: A.pointerChrome }],
		},
		mine: {
			from: at(6),
			to: at(9),
			shots: [
				{ at: 0, src: "idle" },
				{ at: say - at(6) - 0.15, src: "listen" },
				{ at: move - at(6) + b(1), src: "working" },
			],
			camera: [
				{ at: 0, value: cam(960, 540, 0.8, 1, 1240, 520) },
				{ at: at(8) - at(6), value: cam(900, 500, 0.9, 0.9, 1240, 520), easing: ease.out },
				// Bar 8 is the music's fill: the camera leans into Chrome and the cut lands on bar 9.
				{ at: at(9) - at(6), value: cam(1300, 420, 1.25, 0.45, 1180, 470), easing: ease.in },
			],
			pointer: [
				{ at: 0, value: A.pointerChrome },
				{ at: move - at(6), value: A.pointerChrome },
				{ at: move - at(6) + b(1), value: A.pointerNotes },
			],
			keys: { caps: ["⌃", "⌥"], from: say - 0.15, to: release },
			say: { from: say, to: say + 2.2 },
		},
		segments: [
			{
				// 로그인: the notice counts down on the beat, then the filled form.
				from: login,
				to: code,
				shots: [
					{ at: 0, src: "working" },
					{ at: b(4), src: "vault-pw-5" },
					{ at: b(8), src: "vault-pw-3" },
					{ at: b(10), src: "vault-pw-1" },
					{ at: b(12), src: "login-filled" },
				],
				camera: [
					{ at: 0, value: cam(A.chrome.x, A.chrome.y, 1.0, 0.5, 1180, 520) },
					{ at: b(4), value: cam(1340, 470, 1.1, 0.35, 1180, 520), easing: ease.out },
					{ at: b(5.5), value: cam(A.card.x, A.card.y + 20, 1.95, 0.14, 1060, 470) },
					{ at: b(11.5), value: cam(A.card.x - 6, A.card.y + 22, 2.0, 0.1, 1060, 470), easing: ease.out },
					{ at: b(12.6), value: cam(A.login.x, A.login.y, 1.5, 0, 1200, 500) },
					{ at: b(16), value: cam(A.login.x, A.login.y + 10, 1.58, 0, 1200, 500), easing: ease.out },
				],
				pointer: [{ at: 0, value: A.pointerNotes }],
			},
			{
				// 인증 코드: the code page, its notice, the code in, the portal's home.
				from: code,
				to: form,
				shots: [
					{ at: 0, src: "otp-page" },
					{ at: b(2), src: "vault-otp-5" },
					{ at: b(5), src: "vault-otp-3" },
					{ at: b(7), src: "otp-filled" },
					{ at: b(8), src: "home" },
				],
				camera: [
					{ at: 0, value: cam(A.otp.x, A.otp.y, 1.45, 0.2, 1200, 500) },
					{ at: b(2), value: cam(A.otp.x, A.otp.y - 10, 1.52, 0.15, 1200, 500), easing: ease.out },
					{ at: b(3), value: cam(A.card.x, A.card.y + 20, 1.95, 0.14, 1060, 470) },
					{ at: b(6.5), value: cam(A.card.x - 6, A.card.y + 22, 2.0, 0.1, 1060, 470), easing: ease.out },
					{ at: b(7.5), value: cam(A.home.x, A.home.y, 1.15, 0.25, 1180, 520) },
					{ at: b(12), value: cam(A.home.x + 20, A.home.y, 1.24, 0.2, 1180, 520), easing: ease.out },
				],
				pointer: [{ at: 0, value: A.pointerNotes }],
			},
			{
				// 양식: the list, the empty form, the form filled, issued, the download, Picky's answer,
				// and on bar 21 the notes the user kept writing.
				from: form,
				to: ret,
				shots: [
					{ at: 0, src: "cert-list" },
					{ at: b(2), src: "form-empty" },
					{ at: b(4), src: "form-filled" },
					{ at: b(8), src: "issued" },
					{ at: b(12), src: "download" },
					{ at: b(16), src: "answer" },
					{ at: meanwhile - form + b(2), src: "after" },
				],
				camera: [
					{ at: 0, value: cam(A.list.x, A.list.y, 1.3, 0.25, 1180, 520) },
					{ at: b(1.6), value: cam(A.list.x, A.list.y + 10, 1.36, 0.2, 1180, 520), easing: ease.out },
					{ at: b(2.4), value: cam(A.form.x, A.form.y, 1.5, 0.08, 1180, 520) },
					{ at: b(4), value: cam(A.form.x, A.form.y, 1.56, 0.05, 1180, 520), easing: ease.out },
					{ at: b(5), value: cam(A.form.x, A.form.y, 1.95, 0, 1180, 480) },
					{ at: b(7.6), value: cam(A.form.x + 10, A.form.y, 2.0, 0, 1180, 480), easing: ease.out },
					{ at: b(8.6), value: cam(A.issued.x, A.issued.y, 1.6, 0, 1180, 500) },
					{ at: b(11.6), value: cam(A.issued.x + 10, A.issued.y, 1.66, 0, 1180, 500), easing: ease.out },
					{ at: b(12.8), value: cam(A.downloads.x, A.downloads.y, 1.9, 0, 1260, 470) },
					{ at: b(15.6), value: cam(A.downloads.x - 6, A.downloads.y, 1.96, 0, 1260, 470), easing: ease.out },
					{ at: b(16.8), value: cam(A.bubble.x, A.bubble.y, 1.85, 0, 1160, 470) },
					{ at: meanwhile - form, value: cam(A.bubble.x - 10, A.bubble.y - 6, 1.92, 0, 1160, 470), easing: ease.out },
					// "그동안 저는요?": the camera goes to the notes.
					{ at: meanwhile - form + b(2), value: cam(A.memo.x, A.memo.y, 1.85, 0, 1000, 470) },
					{ at: ret - form, value: cam(A.memo.x + 40, A.memo.y + 24, 2.0, 0, 1000, 470), easing: ease.out },
				],
				pointer: [{ at: 0, value: A.pointerNotes }],
			},
		],
		closing: closing(ret, [{ at: 0, src: "after" }]),
		checks: [login + b(13), code + b(9), form + b(9)],
		sounds: [
			[say - 0.15, "key", 0.7],
			[say - 0.09, "key", 0.7],
			[release, "key", 0.5],
			[login + b(4), "tick", 0.5],
			[login + b(8), "tick", 0.4],
			[login + b(10), "tick", 0.4],
			[login + b(12), "press", 0.45],
			[code + b(2), "tick", 0.5],
			[code + b(5), "tick", 0.4],
			[code + b(7), "press", 0.45],
			[form + b(2), "tick", 0.4],
			[form + b(4), "press", 0.45],
			[form + b(8), "press", 0.45],
			[form + b(12), "tick", 0.45],
			[form + b(16), "answer", 0.4],
		],
	};
}

// B, C, and D have no screens yet: an empty panel stands where they will go, cut on each line.
const panels: readonly Cam[] = [
	cam(960, 540, 0.82, 0.9, 1240, 540),
	cam(1100, 480, 1.05, 0.45, 1200, 520),
	cam(820, 600, 1.15, 0.25, 1180, 520),
	cam(1040, 520, 0.95, 0.6, 1220, 540),
	cam(900, 460, 1.2, 0.15, 1180, 500),
];

function placeholder(film: FilmId, lang: Lang, checkAt: (id: string, bars: number) => number, checks: readonly [string, number][]): FilmSpec {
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

const after = (film: FilmId, lang: Lang) => (id: string, bars: number) => snap(cue(film, lang, id).start + bars * BAR);

export function filmSpec(film: FilmId, lang: Lang): FilmSpec {
	switch (film) {
		case "a":
			return filmA(lang);
		// B: the Pickle does all three; the table arrives on the report line.
		case "b":
			return placeholder(film, lang, after(film, lang), [
				["report", 0.25],
				["report", 0.5],
				["report", 0.75],
			]);
		case "c":
			return placeholder(film, lang, after(film, lang), [
				["record", 2],
				["notes", 2],
				["handoff", 3],
			]);
		case "d":
			return placeholder(film, lang, after(film, lang), [
				["ci", 1],
				["review", 2],
				["ci", 2],
			]);
	}
}
