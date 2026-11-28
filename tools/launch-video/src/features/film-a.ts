import type { Lang } from "../lib/design";
import { ease } from "../lib/motion";
import { cam } from "./screen";
import { b, backdropCamera, closing, point, type FilmSpec } from "./spec-kit";
import { at, cue } from "./timing";

// Film A, 재직증명서 떼는 법: a request carried out in the user's Chrome with a login from the Vault.

// Desktop points measured in the A shots (3840x2160 at 2x, take 3 of the real shoot): notes on
// the left (0 to 681), Chrome on the right (681 to 1920).
const KO = {
	chrome: point(1300, 500),
	// The Vault notice in the upper right (1630 to 1902, 48 to 164); its ‘사용 취소’ is at (1725, 142).
	card: { x: 1766, y: 106, w: 272, h: 116 },
	cancel: point(1725, 142),
	login: point(1300, 512), // the login box (1081 to 1520, 311 to 714)
	otp: point(1300, 470), // the code page; the code field is at (1299, 496)
	home: point(1300, 470),
	list: point(1150, 430),
	form: point(1150, 525), // 용도 (465 to 506) and 제출처 (564 to 607); their values start at x 962
	code: point(1240, 450), // the code in its field, framed close
	issued: point(1150, 470), // ‘발급이 완료되었습니다’ at (948, 349), the table below it
	downloads: point(1681, 145), // Chrome's download bubble: 재직증명서_김도키.pdf 188KB · 완료
	bubble: point(561, 445), // Picky's answer beside the pointer (372 to 751, 420 to 469)
	// The notes window whole: its list and body, the pointer and Picky's mark under the lines.
	memo: point(340, 262),
	// The user's pointer stays on the notes the whole time (take 3); Picky's mark rides at (360, 400),
	// just down and right of the tip.
	pointer: point(332, 378),
	// Where the code page's notice is held in the frame (y).
	otpCardAy: 470,
};
// The English shots (public/shots/en/features/a, take 2 of the English shoot): the same windows and
// the same card, but a few things sit lower because their English words wrap (measured in
// en/A-REPORT.md section 6). Each moves its framing by half of what it grew, so it keeps its place.
const EN: typeof KO = {
	...KO,
	// "Enter the 6-digit code shown in your authenticator app." takes two lines: the code field and
	// Verify are 26.5 pt lower (field 501 to 545).
	otp: point(1300, 483),
	code: point(1240, 476),
	// "Two-step verification" runs to x 1385 (‘2단계 인증’ ends at 1234), so held where the Korean is
	// its last letters show cut off under the notice's frame (y 354 to 379). Held lower in the frame,
	// the frame's bottom edge stays above them (y 349, then 345).
	otpCardAy: 540,
	// "Document number" takes two lines: the rows under it and Download PDF are 25 pt lower (696 to 740).
	issued: point(1150, 482),
	// The file name takes two lines: the bubble is 20 pt longer (74 to 208).
	downloads: point(1681, 155),
	// Picky's answer is three lines: 21 pt taller (420 to 491).
	bubble: point(561, 455),
};
const card = (A: typeof KO, from: number, to: number) => ({ from, to, ...A.card, radius: 14 });

// Beats inside the login segment that follow the narration. Korean: "쓰기 전에 알려 주니까" at 2.66 s
// lands the camera on the card at beat 5.5, "싫으면 멈추면 되고요" (4.06 s) drifts to ‘사용 취소’ from
// beat 8 to 11.5. English says it sooner: "It tells me before using it" at 2.1 s, "so I can stop it"
// from 3.57 to 4.6 s, so the card comes at beat 5 and the drift to ‘Cancel use’ runs from beat 7 to 10.5.
const LOGIN_BEATS = {
	ko: { card: 5.5, hold: 8, cancel: 11.5 },
	en: { card: 5, hold: 7, cancel: 10.5 },
};

export function filmA(lang: Lang): FilmSpec {
	const A = lang === "en" ? EN : KO;
	const lb = lang === "en" ? LOGIN_BEATS.en : LOGIN_BEATS.ko;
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
					{ at: b(lb.card), value: cam(A.card.x, A.card.y + 4, 2.3, 0.08, 1000, 470) },
					// "싫으면 멈추면 되고요", "so I can stop it": drift to ‘사용 취소’ (‘Cancel use’, the same place).
					{ at: b(lb.hold), value: cam(A.card.x - 10, A.card.y + 10, 2.36, 0.06, 1000, 470), easing: ease.inOut },
					{ at: b(lb.cancel), value: cam(A.cancel.x + 14, A.cancel.y - 18, 2.4, 0.05, 1000, 470), easing: ease.inOut },
					{ at: b(12.6), value: cam(A.login.x, A.login.y, 1.5, 0, 1180, 520) },
					{ at: b(16), value: cam(A.login.x, A.login.y + 10, 1.58, 0, 1180, 520), easing: ease.out },
				],
				spots: [card(A, b(4.4), b(12.2))],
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
					{ at: b(3), value: cam(A.card.x, A.card.y + 4, 2.3, 0.08, 1000, A.otpCardAy) },
					{ at: b(6.4), value: cam(A.card.x - 8, A.card.y + 8, 2.38, 0.06, 1000, A.otpCardAy), easing: ease.out },
					// The code in its field: 535701 (079521 in English).
					{ at: b(7.2), value: cam(A.code.x, A.code.y, 1.9, 0.05, 1000, 500) },
					{ at: b(9.6), value: cam(A.code.x + 10, A.code.y + 2, 1.98, 0.04, 1000, 500), easing: ease.out },
					{ at: b(10.6), value: cam(A.home.x, A.home.y, 1.15, 0.25, 1180, 520) },
					{ at: b(12), value: cam(A.home.x + 20, A.home.y, 1.2, 0.22, 1180, 520), easing: ease.out },
				],
				spots: [card(A, b(2.4), b(6.9))],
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
