import type { Lang } from "../lib/design";
import { ease, type Keyframe } from "../lib/motion";
import { cam, type Cam, type Shot, type Spot } from "./screen";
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
	/** Light on one thing, the rest pressed dark (the Vault notices). */
	spots?: readonly Spot[];
	/** How fast the camera keeps pushing through a hold (Screen's default 0.004). */
	push?: number;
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

// Desktop points measured in the A shots (3840x2160 at 2x, take 3 of the real shoot): notes on
// the left (0 to 681), Chrome on the right (681 to 1920).
const A = {
	chrome: point(1300, 500),
	// The Vault notice in the upper right (1630 to 1902, 48 to 164); its ‘사용 취소’ is at (1725, 142).
	card: { x: 1766, y: 106, w: 272, h: 116 },
	cancel: point(1725, 142),
	login: point(1300, 512), // the login box (1081 to 1520, 311 to 714)
	otp: point(1300, 470), // the code page; the code field is at (1299, 496)
	home: point(1300, 470),
	list: point(1150, 430),
	form: point(1150, 525), // 용도 (465 to 506) and 제출처 (564 to 607); their values start at x 962
	issued: point(1150, 470), // ‘발급이 완료되었습니다’ at (948, 349), the table below it
	downloads: point(1681, 145), // Chrome's download bubble: 재직증명서_김도키.pdf 188KB · 완료
	bubble: point(561, 445), // Picky's answer beside the pointer (372 to 751, 420 to 469)
	// The notes window whole: its list and body, the pointer and Picky's mark under the lines.
	memo: point(340, 262),
	// The user's pointer stays on the notes the whole time (take 3); Picky's mark rides at (360, 400),
	// just down and right of the tip.
	pointer: point(332, 378),
};
const card = (from: number, to: number) => ({ from, to, ...A.card, radius: 14 });

function filmA(lang: Lang): FilmSpec {
	const login = cue("a", lang, "login").start;
	const code = cue("a", lang, "code").start;
	const form = cue("a", lang, "form").start;
	const meanwhile = cue("a", lang, "meanwhile").start;
	const ret = cue("a", lang, "end").start;
	const say = at(6, 1);
	const release = at(7, 2);
	const m = (seconds: number) => seconds - at(6);
	return {
		backdrop: {
			from: at(2),
			to: at(6),
			shots: [{ at: 0, src: "idle" }],
			dim: 0.66,
			camera: backdropCamera,
			pointer: [{ at: 0, value: A.pointer }],
		},
		mine: {
			from: at(6),
			to: at(9),
			// `working` was shot with the notes window inactive (gray lights, a capture workaround); no
			// framing in these bars reaches the notes' title bar (y < 68), so it can show from the release.
			shots: [
				{ at: 0, src: "idle" },
				{ at: m(say) - 0.15, src: "listen" },
				{ at: m(release) + 0.1, src: "working" },
			],
			camera: [
				// The screen on the right, its edge clear of the words: the pointer and Picky's mark (blue,
				// then amber while it listens) just above the end of the sentence's first line.
				{ at: 0, value: cam(A.pointer.x + 28, A.pointer.y + 22, 1.3, 0.45, 1330, 420) },
				{ at: m(release), value: cam(A.pointer.x + 28, A.pointer.y + 30, 1.38, 0.42, 1330, 420), easing: ease.out },
				// Let go: in on the pointer, where ‘작업 중’ appears.
				{ at: m(release) + b(1), value: cam(470, 370, 1.9, 0.2, 1330, 380), easing: ease.inOut },
				{ at: m(at(8)), value: cam(480, 372, 1.98, 0.18, 1330, 380), easing: ease.out },
				// Bar 8 is the music's fill: the camera leans into Chrome and the cut lands on bar 9.
				{ at: m(at(9)), value: cam(1350, 480, 1.4, 0.4, 1180, 480), easing: ease.in },
			],
			pointer: [{ at: 0, value: A.pointer }],
			keys: { caps: ["⌃", "⌥"], from: say - 0.15, to: release },
			say: { from: say, to: say + 2.2 },
		},
		segments: [
			{
				// 로그인: Chrome, then the notice alone in its light, counting down on the beat; then the filled form.
				// The notes are inactive in `working` and `vault-pw-*`: every frame here keeps their title bar out.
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
					{ at: 0, value: cam(A.chrome.x, A.chrome.y, 1.3, 0.4, 1180, 520) },
					{ at: b(4), value: cam(1380, 440, 1.42, 0.3, 1180, 500), easing: ease.out },
					{ at: b(5.5), value: cam(A.card.x, A.card.y + 4, 2.3, 0.08, 1000, 470) },
					// "싫으면 멈추면 되고요": drift to ‘사용 취소’.
					{ at: b(8), value: cam(A.card.x - 10, A.card.y + 10, 2.36, 0.06, 1000, 470), easing: ease.inOut },
					{ at: b(11.5), value: cam(A.cancel.x + 14, A.cancel.y - 18, 2.4, 0.05, 1000, 470), easing: ease.inOut },
					{ at: b(12.6), value: cam(A.login.x, A.login.y, 1.5, 0, 1180, 520) },
					{ at: b(16), value: cam(A.login.x, A.login.y + 10, 1.58, 0, 1180, 520), easing: ease.out },
				],
				spots: [card(b(4.4), b(12.2))],
				pointer: [{ at: 0, value: A.pointer }],
			},
			{
				// 인증 코드: the code page, its notice in the light, the code in (two beats and more), the home page.
				from: code,
				to: form,
				shots: [
					{ at: 0, src: "otp-page" },
					{ at: b(2), src: "vault-otp-5" },
					{ at: b(4), src: "vault-otp-3" },
					{ at: b(5.5), src: "vault-otp-1" },
					{ at: b(7), src: "otp-filled" },
					{ at: b(10), src: "home" },
				],
				camera: [
					{ at: 0, value: cam(A.otp.x, A.otp.y, 1.45, 0.2, 1180, 500) },
					{ at: b(2), value: cam(A.otp.x, A.otp.y - 10, 1.52, 0.15, 1180, 500), easing: ease.out },
					{ at: b(3), value: cam(A.card.x, A.card.y + 4, 2.3, 0.08, 1000, 470) },
					{ at: b(6.4), value: cam(A.card.x - 8, A.card.y + 8, 2.38, 0.06, 1000, 470), easing: ease.out },
					// The code in its field: 535701.
					{ at: b(7.2), value: cam(1240, 450, 1.9, 0.05, 1000, 500) },
					{ at: b(9.6), value: cam(1250, 452, 1.98, 0.04, 1000, 500), easing: ease.out },
					{ at: b(10.6), value: cam(A.home.x, A.home.y, 1.15, 0.25, 1180, 520) },
					{ at: b(12), value: cam(A.home.x + 20, A.home.y, 1.2, 0.22, 1180, 520), easing: ease.out },
				],
				spots: [card(b(2.4), b(6.9))],
				pointer: [{ at: 0, value: A.pointer }],
			},
			{
				// 양식: the list, the empty form, the form filled, issued, the download; then across the same
				// screen to Picky's answer beside the pointer, there by the downbeat of bar 20.
				from: form,
				to: meanwhile,
				shots: [
					{ at: 0, src: "cert-list" },
					{ at: b(2), src: "form-empty" },
					{ at: b(4), src: "form-filled" },
					{ at: b(8), src: "issued" },
					{ at: b(12), src: "download" },
					{ at: b(16), src: "answer" },
				],
				camera: [
					{ at: 0, value: cam(A.list.x, A.list.y, 1.3, 0.25, 1180, 520) },
					{ at: b(1.6), value: cam(A.list.x, A.list.y + 10, 1.36, 0.2, 1180, 520), easing: ease.out },
					{ at: b(2.4), value: cam(A.form.x, A.form.y, 1.5, 0.08, 1180, 520) },
					{ at: b(4), value: cam(A.form.x, A.form.y, 1.56, 0.05, 1180, 520), easing: ease.out },
					{ at: b(5), value: cam(A.form.x - 40, A.form.y, 2.0, 0, 1100, 480) },
					{ at: b(7.6), value: cam(A.form.x - 30, A.form.y, 2.06, 0, 1100, 480), easing: ease.out },
					{ at: b(8.6), value: cam(A.issued.x, A.issued.y, 1.6, 0, 1180, 500) },
					{ at: b(11.6), value: cam(A.issued.x + 10, A.issued.y, 1.66, 0, 1180, 500), easing: ease.out },
					{ at: b(12.8), value: cam(A.downloads.x, A.downloads.y, 1.94, 0, 1450, 310) },
					{ at: b(15), value: cam(A.downloads.x - 6, A.downloads.y, 2.0, 0, 1450, 310), easing: ease.out },
					{ at: b(16), value: cam(A.bubble.x, A.bubble.y, 2.2, 0, 960, 500), easing: ease.inOut },
					{ at: meanwhile - form, value: cam(A.bubble.x + 6, A.bubble.y + 2, 2.28, 0, 960, 500), easing: ease.out },
				],
				pointer: [{ at: 0, value: A.pointer }],
			},
			{
				// "그동안 저는요? 쓰던 메모를 마저 썼어요.": the notes alone, edge to edge so no Chrome
				// shows, a line more on each step: three lines, four (임대차계약서), five (통장 사본).
				// `memo-2` rather than `after` for the fifth line: Picky's ‘작업 중’ is beside the pointer in
				// both `memo-1` and `memo-2`, so only the line changes between them.
				from: meanwhile,
				to: ret,
				shots: [
					{ at: 0, src: "idle" },
					{ at: b(3), src: "memo-1" },
					{ at: b(5), src: "memo-2" },
				],
				camera: [
					{ at: 0, value: cam(A.memo.x, A.memo.y - 6, 2.83, 0, 960, 540) },
					{ at: ret - meanwhile, value: cam(A.memo.x, A.memo.y + 4, 2.83, 0, 960, 540), easing: ease.out },
				],
				pointer: [{ at: 0, value: A.pointer }],
				push: 0.002,
			},
		],
		closing: closing(ret, [{ at: 0, src: "after" }]),
		checks: [login + b(13), code + b(8), form + b(9)],
		sounds: [
			[say - 0.15, "key", 0.7],
			[say - 0.09, "key", 0.7],
			[release, "key", 0.5],
			[login + b(4), "tick", 0.5],
			[login + b(8), "tick", 0.4],
			[login + b(10), "tick", 0.4],
			[login + b(12), "press", 0.45],
			[code + b(2), "tick", 0.5],
			[code + b(4), "tick", 0.4],
			[code + b(5.5), "tick", 0.4],
			[code + b(7), "press", 0.45],
			[form + b(2), "tick", 0.4],
			[form + b(4), "press", 0.45],
			[form + b(8), "press", 0.45],
			[form + b(12), "tick", 0.45],
			[form + b(16), "answer", 0.4],
			[meanwhile + b(3), "key", 0.35],
			[meanwhile + b(5), "key", 0.35],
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
