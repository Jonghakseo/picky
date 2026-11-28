import type { Lang } from "../lib/design";
import { ease } from "../lib/motion";
import { cam } from "./screen";
import { b, closing, point, type FilmSpec } from "./spec-kit";
import { at, cue } from "./timing";

// Film D, PR 챙기는 법: the Pickle that opened a pull request takes its CI failure and its review
// once the user turns on ‘이 PR 자동관리’; the user decides how far it goes and keeps writing code.

// Desktop points of the D renders (3840x2160 at 2x, D-REPORT section 5): the editor on the left
// (0 to 1100, its code from x 56, line n at y 76 + 27(n - 1)), the Pickle's card (1292 to 1738,
// 245 to 880) and the dock (1748 to 1915, 245 to 367) on the right, the PR window left of the card
// (958 to 1278, from y 255; its foot moves with its content). These are the Korean renders; EN below
// moves what the English words moved (R-REPORT sections 2.3 and 2.4 of the English renders).
const KO = {
	// The PR badge on the card's context line (289 to 309), right end at 1670, growing left.
	badge: point(1640, 299),
	badgeWide: point(1616, 299),
	// Where the pointer presses it: GitHub's mark at its left end, so the arrow leaves the CI and review marks clear.
	badgePress: point(1617, 301),
	badgeWidePress: point(1568, 301),
	// The card's head: the name, ‘완료’ or ‘실행 중’.
	head: point(1500, 265),
	// The dock's Pickle row and the GitHub mark on its glyph's upper right.
	dockMark: point(1902, 269),
	// The PR window of `popover` to `managed` (foot at 520): its middle, the picker, the switch, and
	// the menu's rows (ask 452 to 474, act 474 to 496, merge 496 to 518).
	popover: point(1118, 390),
	picker: point(1124, 465),
	switch: point(1238, 465),
	menuAct: point(1142, 487),
	// The handed-over line (‘자동관리로 PR #128 새 활동을 맡겼어요 · CI 실패’, 1491 to 1726, 682 to 696
	// in `ci-handed` and `ci-working`, measured: D-REPORT's 506 is where it sits later, in `review-handed`),
	// and ‘생각 중’, then ‘작업 중 · 결제 e2e 테스트 실행’, under it (y 729).
	handed: point(1608, 689),
	working: point(1500, 729),
	// The Pickle's answer after the CI fix, just above the composer in `ci-fixed` (642 to 748).
	fixed: point(1475, 695),
	// `review-popover` (foot at 678): the activity box (354 to 430), the review row and the open
	// thread with its comment (442 to 540).
	reviewBox: point(1118, 392),
	comment: point(1118, 500),
	// `review-handed`: the second handed-over line (1444 to 1726, 688 to 702); the answer of
	// `review-done` (1304 to 1634, 619 to 749).
	handedReview: point(1585, 695),
	reviewAnswer: point(1470, 684),
	// `approved-popover` and `styles-*` (foot at 616): ‘이 PR 자동관리’ (521 to 578), its picker at
	// 559, the menu's rows (ask 526 to 548, act 548 to 570, merge 570 to 592), ‘스쿼시 병합’ at
	// (1159 to 1254, 311 to 348), kept clear of the pointer.
	autopilot: point(1118, 550),
	stylePicker: point(1124, 561),
	styleRows: [point(1142, 538), point(1142, 560), point(1142, 582)] as const,
	// The editor's code: line 12 ends on y 373 (`editor-2`), line 23 on 697 (`editor-5`).
	code: point(360, 300),
	// Where the user's pointer rests when it comes from the editor.
	rest: point(1220, 640),
};

// The English renders: the badge, the card's head, the dock, the editor, `popover` to `managed`, and
// the answers sit where the Korean ones do. The handed-over lines are longer (the review's wraps to two
// lines, 677 to 702), and in `review-popover`, `approved-popover`, and `styles-*` the status box takes a
// second line (‘Squash and merge’ goes under ‘Ready to merge.’), so everything under it is 22 to 24 lower.
const EN: typeof KO = {
	...KO,
	// ‘Auto-manage handed new activity on PR #128 to the Pickle · CI failed’, 1351 to 1725, 691 to 702.
	handed: point(1538, 697),
	// ‘Thinking’, then ‘Working · Run the checkout e2e test’ (732 to 743).
	working: point(1500, 737),
	reviewBox: point(1118, 414),
	comment: point(1118, 522),
	// ‘… to the Pickle · 1 review · CI passed’ on two lines, 1342 to 1725, 677 to 702.
	handedReview: point(1534, 690),
	// ‘Manage this PR automatically’ (545 to 602), its picker at 583, the menu's rows 550 to 616.
	autopilot: point(1118, 574),
	stylePicker: point(1124, 585),
	styleRows: [point(1142, 562), point(1142, 584), point(1142, 606)] as const,
};

// Lights on the badge and on the handed-over lines (spots, desktop points).
const BADGE = { x: 1641, y: 299, w: 84, h: 32, radius: 12 };
const BADGE_WIDE = { x: 1616, y: 299, w: 134, h: 32, radius: 12 };
const DOCK_ROW = { x: 1831, y: 276, w: 180, h: 36, radius: 10 };
const HANDED = { x: 1608, y: 689, w: 256, h: 30, radius: 10 };
const HANDED_REVIEW = { x: 1585, y: 695, w: 302, h: 30, radius: 10 };
const HANDED_EN = { x: 1538, y: 697, w: 396, h: 30, radius: 10 };
const HANDED_REVIEW_EN = { x: 1534, y: 690, w: 405, h: 44, radius: 10 };

export function filmD(lang: Lang): FilmSpec {
	const en = lang === "en";
	const D = en ? EN : KO;
	const handedSpot = en ? HANDED_EN : HANDED;
	const handedReviewSpot = en ? HANDED_REVIEW_EN : HANDED_REVIEW;
	const ci = cue("d", lang, "ci").start; // bar 9
	const review = cue("d", lang, "review").start; // bar 13
	const style = cue("d", lang, "style").start; // bar 16
	const meanwhile = cue("d", lang, "meanwhile").start; // bar 21
	const ret = cue("d", lang, "end").start; // bar 23

	// Bars 6 to 8: the badge pressed, the response style picked, the switch turned on.
	const m = (seconds: number) => seconds - at(6);
	const openPr = at(6, 2);
	const openMenu = at(7);
	const pickAct = at(7, 2);
	const press = at(7, 3);
	const lift = en ? point(-30, 30) : point(0, 0);

	// Bars 9 to 12.
	const c = (seconds: number) => seconds - ci;
	const handed = at(9, 3); // "그 PR을 올린 피클한테 넘어가요"
	const working = at(10, 2);
	// "고쳐서 다시 올려요" (19.61); "It fixes it and pushes again" comes later (19.78).
	const fixed = en ? at(10, 3.5) : at(10, 3);
	const passed = at(12);

	// Bars 13 to 15.
	const r = (seconds: number) => seconds - review;
	const peek = at(13, 1);
	const reviewHanded = at(13, 3); // "반영하고"
	const reviewDone = at(14, 1); // "답글까지 달아요"
	const approved = at(15);

	// Bars 16 to 20: the menu opens on the user's choice, then the highlight walks the three phrases.
	const s = (seconds: number) => seconds - style;
	// English says its three sooner: "my call:" (31.4), "ask first" (32.1), "act on its own" (33.19),
	// "or act and merge" (34.2, its "act" at 34.69): the menu opens on "call", each row lights on its words.
	const menu = en ? at(16, 3.5) : at(17);
	const ask = en ? at(17) : at(17, 1); // 물어보고 하게 (32.52)
	const act = en ? at(17, 2.5) : at(17, 3.5); // 알아서 하게 (33.71)
	const merge = en ? at(18, 1) : at(18, 1.5); // 병합까지 하게 (34.76)
	const back = at(19); // the pointer comes back to the checked row
	const keep = at(20); // and the menu closes on it: the choice stays ‘알아서 대응’

	// Bars 21 and 22: a step of code on each beat pair.
	const w = (seconds: number) => seconds - meanwhile;
	const steps = [meanwhile, at(21, 2), at(22), at(22, 2)] as const;

	return {
		backdrop: {
			from: at(2),
			to: at(6),
			shots: [{ at: 0, src: "card" }],
			dim: 0.62,
			// Nearer than A's backdrop: the Pickle's card with its PR badge, the editor's edge beside it.
			camera: [
				{ at: 0, value: cam(1480, 470, 1.15, 0.8, 1260, 560) },
				{ at: at(5) - at(2), value: cam(1470, 460, 1.2, 0.8, 1250, 550), easing: ease.out },
				{ at: at(6) - at(2), value: cam(1560, 380, 1.45, 0.45, 1300, 420), easing: ease.inOut },
			],
		},
		mine: {
			from: at(6),
			to: at(9),
			shots: [
				{ at: 0, src: "card" },
				{ at: m(openPr), src: "popover" },
				{ at: m(openMenu), src: "style-menu" },
				{ at: m(pickAct), src: "style-act" },
				{ at: m(press), src: "managed" },
			],
			camera: [
				// The card's head and its badge in the upper right, clear of the amber words.
				{ at: 0, value: cam(D.badge.x - 60, D.badge.y + 60, 1.7, 0.3, 1330, 380) },
				{ at: m(openPr), value: cam(D.badge.x - 70, D.badge.y + 64, 1.76, 0.28, 1330, 380), easing: ease.out },
				// The window opens: its lower half, the picker and the switch, on the right of the frame.
				// English's amber name is two lines and reaches the window's foot: there the window sits
				// about 60 px higher and further right, so the open menu's last row clears the name.
				{ at: m(openPr) + b(1.4), value: cam(D.popover.x + 20 + lift.x, D.popover.y + 30 + lift.y, 1.95, 0.12, 1500, 400), easing: ease.inOut },
				{ at: m(press), value: cam(D.popover.x + 30 + lift.x, D.popover.y + 34 + lift.y, 2.02, 0.1, 1500, 400), easing: ease.out },
				{ at: m(press) + 0.4, value: cam(D.popover.x + 32 + lift.x, D.popover.y + 36 + lift.y, 2.04, 0.1, 1500, 400), easing: ease.out },
				// On: across to the dock, where the Pickle now carries GitHub's mark.
				{ at: m(at(8, 1)), value: cam(D.dockMark.x - 50, D.dockMark.y + 30, 2.2, 0.1, 1400, 420), easing: ease.inOut },
				{ at: m(at(8, 2)), value: cam(D.dockMark.x - 54, D.dockMark.y + 32, 2.26, 0.09, 1400, 420), easing: ease.out },
				// Bar 8 is the fill: the camera leans back to the card and the cut lands on bar 9.
				{ at: m(at(9)), value: cam(D.badge.x - 40, D.badge.y + 60, 1.9, 0.3, 1300, 420), easing: ease.in },
			],
			pointer: [
				{ at: 0, value: point(D.badge.x - 90, D.badge.y + 110) },
				{ at: m(openPr) - 0.1, value: D.badgePress, easing: ease.inOut },
				{ at: m(openPr) + 0.15, value: D.badgePress },
				{ at: m(openMenu) - 0.1, value: D.picker, easing: ease.inOut },
				// The drawn menu cannot follow the pointer's hover: it moves to its row just before the press.
				{ at: m(pickAct) - 0.35, value: D.picker },
				{ at: m(pickAct) - 0.04, value: D.menuAct, easing: ease.inOut },
				{ at: m(pickAct) + 0.05, value: D.menuAct },
				{ at: m(press) - 0.08, value: D.switch, easing: ease.inOut },
			],
			// The Pickle's row in the dock, with GitHub's mark, in its own light through the fill.
			spots: [{ from: m(at(8, 1)) - 0.3, to: m(at(9)) + 0.4, ...DOCK_ROW }],
			press,
		},
		segments: [
			{
				// "CI가 깨지면": the badge's failure. "그 PR을 올린 피클한테 넘어가요": the handed-over line and
				// ‘실행 중’, then ‘작업 중’. "고쳐서 다시 올려요": its answer, CI running again. Bar 12: passed.
				// The user is typing in the editor: no pointer (macOS hides it while typing).
				from: ci,
				to: review,
				shots: [
					{ at: 0, src: "ci-failed" },
					{ at: c(handed), src: "ci-handed" },
					{ at: c(working), src: "ci-working" },
					{ at: c(fixed), src: "ci-fixed" },
					{ at: c(passed), src: "ci-passed" },
				],
				camera: [
					// The badge's red cross, the rest pressed dark.
					{ at: 0, value: cam(D.badge.x, D.badge.y + 10, 2.5, 0.16, 1250, 430) },
					{ at: c(handed) - 0.2, value: cam(D.badge.x - 4, D.badge.y + 12, 2.56, 0.15, 1250, 430), easing: ease.out },
					// The handed-over line, in its own light.
					{ at: c(handed) + 0.35, value: cam(D.handed.x - 20, D.handed.y - 40, 2.3, 0.06, 1200, 440), easing: ease.inOut },
					{ at: c(working) - 0.1, value: cam(D.handed.x - 26, D.handed.y - 36, 2.36, 0.05, 1200, 440), easing: ease.out },
					// ‘작업 중’ under it.
					{ at: c(working) + 0.3, value: cam(D.handed.x - 60, D.working.y - 40, 2.3, 0.05, 1200, 440), easing: ease.inOut },
					// The answer: fixed and pushed again.
					{ at: c(fixed) + 0.35, value: cam(D.fixed.x + 20, D.fixed.y - 30, 2.0, 0.08, 1050, 480), easing: ease.inOut },
					{ at: c(passed) - 0.4, value: cam(D.fixed.x + 26, D.fixed.y - 34, 2.06, 0.07, 1050, 480), easing: ease.out },
					// Bar 12: the badge's check.
					{ at: c(passed) + 0.3, value: cam(D.badge.x, D.badge.y + 10, 2.5, 0.16, 1250, 430), easing: ease.inOut },
					{ at: review - ci, value: cam(D.badge.x - 4, D.badge.y + 12, 2.56, 0.15, 1250, 430), easing: ease.out },
				],
				spots: [
					{ from: 0.1, to: c(handed), ...BADGE },
					{ from: c(handed) + 0.3, to: c(working) + 0.1, ...handedSpot },
					{ from: c(passed) + 0.35, to: review - ci + 0.4, ...BADGE },
				],
			},
			{
				// "리뷰가 달려도요": the badge's change request, the window with the comment. "반영하고": the
				// handed-over line. "답글까지 달아요": the answer. Bar 15: approved.
				from: review,
				to: style,
				shots: [
					{ at: 0, src: "review" },
					{ at: r(peek), src: "review-popover" },
					{ at: r(reviewHanded), src: "review-handed" },
					{ at: r(reviewDone), src: "review-done" },
					{ at: r(approved), src: "approved" },
				],
				camera: [
					{ at: 0, value: cam(D.badgeWide.x, D.badgeWide.y + 10, 2.5, 0.16, 1250, 430) },
					{ at: r(peek) - 0.1, value: cam(D.badgeWide.x - 4, D.badgeWide.y + 12, 2.56, 0.15, 1250, 430), easing: ease.out },
					// The window: who asked for changes, and the comment on its thread.
					{ at: r(peek) + 0.35, value: cam(D.comment.x, D.comment.y - 50, 2.0, 0.08, 1000, 470), easing: ease.inOut },
					{ at: r(reviewHanded) - 0.05, value: cam(D.comment.x + 4, D.comment.y - 48, 2.06, 0.07, 1000, 470), easing: ease.out },
					{ at: r(reviewHanded) + 0.35, value: cam(D.handedReview.x - 20, D.handedReview.y - 40, 2.1, 0.08, 1150, 480), easing: ease.inOut },
					{ at: r(reviewDone) + 0.35, value: cam(D.reviewAnswer.x, D.reviewAnswer.y - 20, 2.0, 0.08, 1100, 480), easing: ease.inOut },
					{ at: r(approved) - 0.3, value: cam(D.reviewAnswer.x + 6, D.reviewAnswer.y - 22, 2.06, 0.07, 1100, 480), easing: ease.out },
					// Bar 15: approved.
					{ at: r(approved) + 0.3, value: cam(D.badge.x, D.badge.y + 10, 2.5, 0.16, 1250, 430), easing: ease.inOut },
					{ at: style - review, value: cam(D.badge.x - 4, D.badge.y + 12, 2.56, 0.15, 1250, 430), easing: ease.out },
				],
				spots: [
					{ from: 0, to: r(peek) + 0.1, ...BADGE_WIDE },
					{ from: r(reviewHanded) + 0.3, to: r(reviewDone), ...handedReviewSpot },
					{ from: r(approved) + 0.35, to: style - review + 0.4, ...BADGE },
				],
				// The user looks: the badge pressed, pressed again to close the window, then back to the editor.
				pointer: [
					{ at: 0, value: D.rest },
					{ at: r(peek) - 0.1, value: D.badgeWidePress, easing: ease.inOut },
					{ at: r(reviewHanded) - 0.1, value: D.badgeWidePress },
					{ at: r(reviewHanded) + 0.8, value: point(900, 720), easing: ease.inOut },
				],
			},
			{
				// "어디까지 맡길지는 제가 정해요": ‘이 PR 자동관리’ in the window. The menu opens on the user's
				// choice; "물어보고 하게, 알아서 하게, 병합까지 하게": the highlight on each. Then the pointer
				// goes back to the checked row and the menu closes there. The highlight is not left on
				// ‘알아서 대응하고 병합’ for the rest of the line: held, it reads as the user choosing to merge.
				from: style,
				to: meanwhile,
				shots: [
					{ at: 0, src: "approved-popover" },
					{ at: s(menu), src: "styles-act" },
					{ at: s(ask), src: "styles-ask" },
					{ at: s(act), src: "styles-act" },
					{ at: s(merge), src: "styles-merge" },
					{ at: s(back), src: "styles-act" },
					{ at: s(keep), src: "approved-popover" },
				],
				camera: [
					{ at: 0, value: cam(D.autopilot.x + 10, D.autopilot.y - 30, 1.9, 0.14, 940, 420) },
					{ at: s(menu), value: cam(D.autopilot.x + 6, D.autopilot.y - 20, 1.98, 0.12, 940, 420), easing: ease.out },
					{ at: s(menu) + 0.4, value: cam(D.styleRows[1].x - 20, D.styleRows[1].y - 10, 2.15, 0.06, 1000, 450), easing: ease.inOut },
					{ at: meanwhile - style, value: cam(D.styleRows[1].x - 16, D.styleRows[1].y - 4, 2.25, 0.04, 1000, 450), easing: ease.out },
				],
				push: 0.002,
				pointer: [
					{ at: 0, value: point(D.stylePicker.x + 80, D.stylePicker.y - 70) },
					{ at: s(menu) - 0.1, value: D.stylePicker, easing: ease.inOut },
					{ at: s(menu) + 0.1, value: D.stylePicker },
					{ at: s(ask) - 0.05, value: D.styleRows[0], easing: ease.inOut },
					{ at: s(act) - 0.25, value: D.styleRows[0] },
					{ at: s(act) - 0.05, value: D.styleRows[1], easing: ease.inOut },
					{ at: s(merge) - 0.25, value: D.styleRows[1] },
					{ at: s(merge) - 0.05, value: D.styleRows[2], easing: ease.inOut },
					{ at: s(back) - 0.25, value: D.styleRows[2] },
					{ at: s(back) - 0.05, value: D.styleRows[1], easing: ease.inOut },
					{ at: s(keep) + 0.2, value: D.styleRows[1] },
					{ at: s(keep) + 1.1, value: point(D.stylePicker.x + 80, D.stylePicker.y - 70), easing: ease.inOut },
				],
			},
			{
				// "그동안 저는요? 다음 걸 만들었어요.": the editor's code alone, a step more on each half bar.
				from: meanwhile,
				to: ret,
				shots: steps.map((when, index) => ({ at: w(when), src: `editor-${index + 2}` })),
				camera: [
					{ at: 0, value: cam(D.code.x, D.code.y, 1.9, 0, 600, 470) },
					{ at: ret - meanwhile, value: cam(D.code.x, D.code.y + 215, 1.92, 0, 600, 470), easing: ease.inOut },
				],
				push: 0.002,
			},
		],
		closing: closing(ret, [{ at: 0, src: "editor-5" }]),
		// CI 확인하고 when the failure goes to the Pickle; 리뷰 반영하고 on its answer; 다시 올리고 once it pushed.
		checks: [handed + b(1), reviewDone + b(1), fixed + b(2)],
		sounds: [
			[openPr, "press", 0.35],
			[openMenu, "press", 0.3],
			[pickAct, "press", 0.3],
			[press, "press", 0.6],
			[handed, "tick", 0.35],
			[fixed, "answer", 0.3],
			[passed, "tick", 0.4],
			[peek, "press", 0.3],
			[reviewHanded, "press", 0.25],
			[reviewDone, "answer", 0.3],
			[approved, "tick", 0.4],
			[menu, "press", 0.3],
			[ask, "tick", 0.25],
			[act, "tick", 0.25],
			[merge, "tick", 0.25],
			[back, "tick", 0.25],
			[keep, "press", 0.3],
			...steps.slice(1).map((when): [number, string, number] => [when, "key", 0.3]),
		],
	};
}
