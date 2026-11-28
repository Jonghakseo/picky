import type { Lang } from "../lib/design";
import { ease } from "../lib/motion";
import { coffee, phoneScene, type PhonePose } from "./film-b-scenes";
import { cam } from "./screen";
import { after, b, closing, point, type FilmSpec } from "./spec-kit";
import { at, cue } from "./timing";

// Film B, 견적서 비교하는 법: a long job handed to a Pickle from Quick Input; the user keeps
// writing, adds a condition while it works, answers its question on the phone away from the
// desk, and comes back to the comparison table.

// Desktop points measured in the B shots (3840x2160 at 2x), from the reshoot (B3-REPORT, take
// b3/t1). The notes on the left (0 to 900, 31 to 997; its title bar is gray in `created` and the
// Quick Input shots, so those frames keep below it), a Finder window of the quotes beside it
// (910 to 1282, 469 to 902), the Pickle's card (1292 to 1737, 244 to 882) and the dock list
// (1748 to 1914, 245 to 365) on the right; the report panel (682 to 1282) covers the Finder window.
const KO = {
	// The user's pointer on the notes; Picky's mark rides just down and right of the tip (550, 440).
	pointer: point(522, 418),
	// Quick Input opens beside the pointer (539 to 867, 432 to 471).
	quick: point(703, 452),
	// The three quotes in the Finder window: icons at y 566, names on y 612 to 628, x 935 to 1243.
	files: point(1086, 585),
	// ‘작업 중’ beside the pointer once the request is sent (562 to 694, 390 to 420).
	working: point(628, 405),
	// The dock's list (1748 to 1914, 245 to 365) and the new Pickle's row in it, pressed right of its name
	// (the take pressed (1800, 273), on the name; the pointer there would cover it).
	dock: point(1831, 305),
	dockList: { x: 1831, y: 305, w: 176, h: 128 },
	row: point(1858, 278),
	// The note's body as it grows: x 304 to 860; its last paragraph from 247, three lines to 300.
	memo: point(582, 272),
	// The Pickle's card, its head (the name and ‘실행 중’ on y 268), its composer (771 to 869), and
	// where the pointer rests in the composer, clear of the words. Picky's mark parks below the card
	// while the pointer is over it, as it does in the shots.
	card: point(1515, 563),
	head: point(1500, 282),
	composer: point(1515, 820),
	composerPointer: point(1690, 795),
	// The follow-up's bubble once sent, with ‘수정 · 전송 취소’ under it (1500 to 1726, 641 to 695).
	bubble: point(1613, 668),
	// The report panel (682 to 1282, 244 to 882) and its table of three (707 to 1257, 372 to 523);
	// the search button with its focus ring sits on the panel's head (1117, 263).
	report: point(982, 560),
	table: point(920, 486),
	// Bars 2 to 5: the quote chosen in the Finder window, held at the frame's right edge (달토끼, the first icon).
	backdropX: 540,
};
// The English shots (public/shots/en/features/b, take 1 of the English shoot; en/B-REPORT.md section 5):
// the same windows in the same places. What moved is where English words are longer.
const EN: typeof KO = {
	...KO,
	// The dock cuts the name at "Compare the t…", which ends at 1854.5 (the Korean name at 1844.5):
	// pressed further right, the pointer stays off its last letters.
	row: point(1866, 278),
	// The sent bubble is wider and 29 pt lower (1429 to 1726, 670 to 707): held at its middle.
	bubble: point(1590, 690),
	// The Finder icons sort by English name, so the chosen quote (Daltokki Pack) is the middle icon,
	// 111 pt right of the Korean one: the backdrop looks that much further right to keep it in.
	backdropX: 640,
};

// The phone, in the web app's CSS px (build/launch-video/phone/manifest.json) and the phone's screen points.
// The Korean take's totals added VAT, first answer and last; the English take's exclude it ("excludes VAT"
// in its report), so the English phone picks ‘VAT excluded’.
const PICKS = { ko: "incl", en: "excl" } as const;
const PHONE_KO = {
	// The choice on `phone-question` (25, 458, 307x44; ‘부가세 별도’ at 506; ‘VAT excluded’ 507 to 551).
	option: { incl: point(178, 480), excl: point(178, 528) },
	submit: point(217, 603), // ‘제출’ once a choice is picked (102, 581, 230x44)
	// The notification on the lock screen, its top in screen points; pressed in its middle.
	notificationTop: 560,
	notificationTap: point(318, 618),
	// The lock screen's clock: the desk's menu bar reads 1:17 in `followup-sent` and 1:18 in `done`.
	clock: "1:18",
	date: "11월 27일 금요일",
	// The notification's words: the room's title (the Pickle's name) and push-copy.ts's `question`.
	notification: { when: "지금", title: "견적서 세 개 비교", body: "답을 기다리고 있어요" },
};
const PHONE_EN: typeof PHONE_KO = {
	...PHONE_KO,
	// The English desk reads 1:48 PM from `followup-sent` to `report`.
	clock: "1:48",
	date: "Friday, November 27",
	notification: { when: "now", title: "Compare the three quotes", body: "Waiting for your answer" },
};

// Beats of the English lines that differ from the Korean ones (cues.en.json).
// Bars 6 to 8: the Quick Input field shows the end of the long English sentence only ("…ve a Pickle compare
// the three quotes"), so the English film keeps the empty panel until Return and never shows
// `quick-input-typed`; the amber sentence is what is typed. That sentence takes two wide lines and would lie
// over the quotes' names in the Finder window, so the English camera holds the desk higher (`ay`).
// Bars 15 to 18: "my phone tells me when the Pickle has a question" starts at 30.66 s, a beat before
// "피클이 물어볼 게 생기면" (31.22 s): the notification comes on beat 1 of bar 16 and stays to be read until
// "question" (32.06 s), when the room opens on it; "I answer there" (32.83 s) picks on beat 2 of bar 17 and
// ‘Submit’ follows a beat later, so "and the work goes on" (33.74 s) has the room running again.
// Bar 21: "coffee" is at 42.03 s, a beat after "커피를" (41.4 s).
const BEATS = {
	ko: { typedShot: true, mineAy: [450, 450, 440, 440, 420, 420], notify: [16, 3], opened: [17, 0], picked: [17, 3], submit: [18, 0], land: [21, 2.85] },
	en: { typedShot: false, mineAy: [450, 420, 370, 360, 340, 335], notify: [16, 1], opened: [17, 0], picked: [17, 2], submit: [17, 3], land: [21, 3.85] },
} as const;

export function filmB(lang: Lang): FilmSpec {
	const B = lang === "en" ? EN : KO;
	const PHONE = lang === "en" ? PHONE_EN : PHONE_KO;
	const PICK = lang === "en" ? PICKS.en : PICKS.ko;
	const beats = lang === "en" ? BEATS.en : BEATS.ko;
	const ay = beats.mineAy;
	const dock = cue("b", lang, "dock").start; // bar 9
	const more = cue("b", lang, "more").start; // bar 12
	const phone = cue("b", lang, "phone").start; // bar 15
	const report = cue("b", lang, "report").start; // bar 19
	const meanwhile = cue("b", lang, "meanwhile").start; // bar 21
	const ret = cue("b", lang, "end").start; // bar 23

	// Bars 6 to 8: Control twice opens Quick Input, the sentence is typed, Return sends it.
	// The second press opens the panel on the beat; the sentence starts as it opens.
	const taps = [at(6, 0.7), at(6, 1)] as const;
	const open = taps[1];
	const say = { from: open + 0.05, to: at(7, 0.8) };
	const typed = at(7, 1);
	const send = at(7, 2);
	const m = (seconds: number) => seconds - at(6);

	// Bars 9 to 11: the dock, then the note growing a line on the beat, then the pointer goes to the Pickle.
	const d = (seconds: number) => seconds - dock;
	const toMemo = at(10, 0.25);
	const grow = [at(10, 1), at(10, 3)] as const;
	const press = at(11, 3.5);

	// Bars 12 to 14: the card, its composer, the second sentence typed and sent.
	const r = (seconds: number) => seconds - more;
	const focus = at(13);
	const sayMore = { from: at(14), to: at(14, 2.6), out: at(14, 3.45) };
	const sent = at(14, 3);

	// Bars 15 to 18: the phone. The notification on the beat its phrase starts, pressed on the next;
	// "거기서 답하면": a choice, then ‘제출’ a beat later.
	const p = (seconds: number) => seconds - phone;
	const notify = at(beats.notify[0], beats.notify[1]);
	const opened = at(beats.opened[0], beats.opened[1]);
	const picked = at(beats.picked[0], beats.picked[1]);
	const submit = at(beats.submit[0], beats.submit[1]);

	// Bars 21 and 22: the coffee set down on "커피를" ("coffee").
	const land = at(beats.land[0], beats.land[1]);

	const pose = (px: number, py: number, ax: number, ay: number, zoom: number, turn: number): PhonePose => ({ px, py, ax, ay, zoom, turn });
	const phoneCenter = { ax: 1395, ay: 540 };

	return {
		backdrop: {
			from: at(2),
			to: at(6),
			shots: [{ at: 0, src: "quotes" }],
			dim: 0.62,
			// Nearer than the other films' backdrop: the quote opened in Quick Look, its lines, and the
			// file chosen in the Finder window beside it, so the dark screen still reads as a quote looked at.
			camera: [
				{ at: 0, value: cam(B.backdropX, 380, 1.22, 0.8, 1250, 540) },
				{ at: at(5) - at(2), value: cam(B.backdropX - 10, 370, 1.27, 0.8, 1240, 530), easing: ease.out },
				{ at: at(6) - at(2), value: cam(760, 500, 1.06, 0.6, 1260, 520), easing: ease.inOut },
			],
		},
		mine: {
			from: at(6),
			to: at(9),
			shots: [
				{ at: 0, src: "idle" },
				{ at: m(open), src: "quick-input-open" },
				...(beats.typedShot ? [{ at: m(typed), src: "quick-input-typed" }] : []),
				{ at: m(send), src: "created" },
			],
			camera: [
				// The pointer on the note with the three quotes beside it, below the note's title bar
				// (gray in these shots): Quick Input opens between them, and the sentence typed into it
				// stays clear of the words in the lower left.
				{ at: 0, value: cam(870, 540, 1.14, 0.28, 1170, ay[0]) },
				{ at: m(open), value: cam(876, 536, 1.18, 0.25, 1170, ay[1]), easing: ease.out },
				// In a little while the sentence is typed: the panel and the file names both still in.
				{ at: m(open) + b(1.4), value: cam(890, 540, 1.32, 0.18, 1180, ay[2]), easing: ease.inOut },
				{ at: m(send), value: cam(894, 540, 1.36, 0.17, 1180, ay[3]), easing: ease.out },
				// Sent: ‘작업 중’ beside the pointer, the quotes still beside it.
				{ at: m(send) + b(1.2), value: cam(B.working.x + 240, B.working.y + 110, 1.46, 0.16, 1150, ay[4]), easing: ease.inOut },
				{ at: m(at(8)), value: cam(B.working.x + 250, B.working.y + 110, 1.5, 0.15, 1150, ay[5]), easing: ease.out },
				// Bar 8 is the fill: the camera leans to the dock and the cut lands on bar 9.
				{ at: m(at(9)), value: cam(B.dock.x - 200, B.dock.y + 60, 1.45, 0.35, 1250, 450), easing: ease.in },
			],
			pointer: [{ at: 0, value: B.pointer }],
			keys: { caps: ["⌃", "⌃"], taps, from: taps[0], to: taps[1] + 0.14 },
			say,
		},
		segments: [
			{
				// "피클은 독에서 따로 일해요": the new Pickle in the dock, large. "저는 쓰던 문서를 계속 쓰고요":
				// across the same screen to the note, a line more on each beat. Then the pointer goes to the
				// Pickle and presses it just before bar 12.
				from: dock,
				to: more,
				shots: [
					{ at: 0, src: "created" },
					{ at: d(grow[0]), src: "running-1" },
					{ at: d(grow[1]), src: "running-2" },
				],
				camera: [
					// The dock large near the middle, the rest pressed dark: the name and its ring.
					{ at: 0, value: cam(B.dock.x, B.dock.y, 2.7, 0.14, 1020, 500) },
					{ at: d(toMemo) - 0.55, value: cam(B.dock.x - 6, B.dock.y + 2, 2.78, 0.12, 1020, 500), easing: ease.out },
					// The note, kept below its title bar (gray in `created`, still up until the first line lands).
					{ at: d(toMemo) + 0.1, value: cam(B.memo.x, B.memo.y + 24, 1.95, 0.04, 980, 380), easing: ease.inOut },
					{ at: d(at(11, 1.5)), value: cam(B.memo.x + 16, B.memo.y + 28, 2.02, 0.03, 980, 380), easing: ease.out },
					// To the dock with the pointer.
					{ at: d(press) - 0.25, value: cam(B.row.x - 60, B.row.y + 40, 1.8, 0.1, 1330, 440), easing: ease.inOut },
					{ at: d(more), value: cam(B.row.x - 64, B.row.y + 40, 1.84, 0.1, 1330, 440), easing: ease.out },
				],
				spots: [{ from: 0, to: d(toMemo) - 0.05, ...B.dockList, radius: 14 }],
				pointer: [
					{ at: 0, value: B.pointer },
					{ at: d(at(11, 1.5)), value: B.pointer },
					{ at: d(press) - 0.1, value: B.row, easing: ease.inOut },
				],
			},
			{
				// "조건이 더 생각나면, 일하는 중에 던지면 돼요": the card, then its composer; bar 14's sentence
				// lands in the lower left, so the composer sits in the upper right of the frame.
				from: more,
				to: phone,
				shots: [
					{ at: 0, src: "card" },
					{ at: r(sayMore.from), src: "followup-typed" },
					{ at: r(sent), src: "followup-sent" },
				],
				camera: [
					// The card opened from the dock: its name and ‘실행 중’ near, the request below them.
					{ at: 0, value: cam(B.head.x, B.head.y + 90, 1.8, 0.16, 1120, 330) },
					{ at: r(at(12, 3.5)), value: cam(B.head.x - 4, B.head.y + 96, 1.86, 0.14, 1120, 330), easing: ease.out },
					{ at: r(focus), value: cam(B.composer.x, B.composer.y - 60, 1.62, 0.12, 1380, 420), easing: ease.inOut },
					// While the sentence is typed the composer and the room above it, where the bubble goes,
					// hold in the upper right: the bubble is there to read the moment it is sent.
					{ at: r(sayMore.from) - 0.3, value: cam(B.composer.x + 20, B.composer.y - 70, 1.68, 0.1, 1400, 400), easing: ease.out },
					{ at: r(sayMore.from) + 0.3, value: cam(B.bubble.x - 40, B.bubble.y + 82, 1.72, 0.08, 1420, 330), easing: ease.inOut },
					{ at: r(sent), value: cam(B.bubble.x - 40, B.bubble.y + 76, 1.76, 0.08, 1420, 330), easing: ease.out },
					{ at: r(phone), value: cam(B.bubble.x - 40, B.bubble.y + 72, 1.8, 0.08, 1420, 330), easing: ease.out },
				],
				pointer: [
					{ at: 0, value: B.row },
					{ at: r(at(12, 3)), value: B.row },
					{ at: r(focus) - 0.08, value: B.composerPointer, easing: ease.inOut },
				],
			},
			{
				// "자리를 떠도 돼요": the desk backs away into the dark and the phone comes up, locked.
				// The notification on its phrase, pressed; the room; a choice; ‘제출’; the work goes on.
				from: phone,
				to: report,
				camera: [{ at: 0, value: cam(B.card.x, B.card.y, 1.2, 0.2, 1300, 520) }],
				scene: phoneScene({
					desk: {
						shot: "card-working",
						camera: [
							{ at: 0, value: cam(B.bubble.x - 40, B.bubble.y + 72, 1.8, 0.08, 1420, 330) },
							{ at: 1.1, value: cam(B.card.x - 300, B.card.y, 0.72, 0.9, 760, 560), easing: ease.inOut },
							{ at: report - phone, value: cam(B.card.x - 330, B.card.y, 0.68, 0.95, 740, 560), easing: ease.out },
						],
						dimFrom: 0.15,
						dimTo: 1.1,
						dim: 0.74,
					},
					rise: [0.2, 1.05],
					pose: [
						{ at: 0, value: pose(201, 437, phoneCenter.ax, phoneCenter.ay, 1.0, 1) },
						{ at: p(notify) - 0.1, value: pose(201, 450, phoneCenter.ax, phoneCenter.ay, 1.03, 0.9), easing: ease.out },
						// The notification, near enough to read.
						{ at: p(notify) + 0.45, value: pose(201, PHONE.notificationTop + 44, phoneCenter.ax, 520, 1.45, 0.6), easing: ease.inOut },
						{ at: p(opened), value: pose(201, PHONE.notificationTop + 44, phoneCenter.ax, 520, 1.48, 0.58), easing: ease.out },
						// The room: in on the question.
						{ at: p(opened) + 0.6, value: pose(190, 570, phoneCenter.ax, 560, 1.45, 0.45), easing: ease.inOut },
						{ at: p(submit), value: pose(190, 578, phoneCenter.ax, 560, 1.5, 0.4), easing: ease.out },
						// "일은 이어져요": ‘실행 중’ at the top and ‘생각 중’ below the answer, both in the frame.
						{ at: p(submit) + 0.8, value: pose(201, 382, phoneCenter.ax, 540, 1.34, 0.45), easing: ease.inOut },
						{ at: report - phone, value: pose(201, 382, phoneCenter.ax, 540, 1.37, 0.43), easing: ease.out },
					],
					clock: PHONE.clock,
					date: PHONE.date,
					notification: {
						at: p(notify),
						app: "Picky",
						...PHONE.notification,
						y: PHONE.notificationTop,
					},
					open: { at: p(opened), tap: PHONE.notificationTap },
					screens: [
						{ at: p(opened), src: "phone-question" },
						{ at: p(picked), src: `phone-picked-${PICK}`, tap: PHONE.option[PICK] },
						{ at: p(submit), src: `phone-answered-${PICK}`, tap: PHONE.submit },
					],
				}),
			},
			{
				// "돌아오면 비교표가 와 있고요": back at the desk, done; the report opens on the beat and the
				// camera goes into its table, the three companies and their totals.
				from: report,
				to: meanwhile,
				shots: [
					{ at: 0, src: "done" },
					{ at: b(1), src: "report" },
				],
				camera: [
					// Done: the card's last answer and the dock's mark, with the room on the left where the report opens.
					{ at: 0, value: cam(B.card.x - 160, B.card.y - 40, 1.4, 0.3, 1180, 500) },
					{ at: b(1), value: cam(B.card.x - 190, B.card.y - 46, 1.46, 0.26, 1180, 500), easing: ease.out },
					// The companies and their totals; the panel's head, with its focused search button, above the frame.
					{ at: b(2.4), value: cam(B.table.x, B.table.y, 1.95, 0.05, 980, 400), easing: ease.inOut },
					{ at: meanwhile - report, value: cam(B.table.x + 8, B.table.y + 2, 2.0, 0.04, 980, 400), easing: ease.out },
				],
				pointer: [{ at: 0, value: B.pointer }],
			},
			{
				// "그동안 저는요? 커피를 사 왔어요.": the screen backs off a little and a cup is set down in
				// front of it, on "커피를"; then the camera pushes in very slowly.
				from: meanwhile,
				to: ret,
				shots: [{ at: 0, src: "after" }],
				camera: [
					{ at: 0, value: cam(B.report.x, B.report.y - 20, 1.25, 0.3, 860, 470) },
					// The screen backs off and up: the desk in front of it, where the cup goes.
					{ at: land - meanwhile - 0.1, value: cam(B.report.x + 40, B.report.y - 20, 0.86, 0.36, 780, 400), easing: ease.inOut },
					{ at: ret - meanwhile, value: cam(B.report.x + 44, B.report.y - 20, 0.88, 0.35, 780, 400), easing: ease.out },
				],
				pointer: [{ at: 0, value: B.pointer }],
				push: 0.002,
				over: coffee({ land: land - meanwhile, x: 1500, bottom: 1010, height: 640, desk: 868, dimFrom: 0.5, dimTo: land - meanwhile - 0.1 }),
			},
		],
		sayMore,
		closing: closing(ret, [{ at: 0, src: "after" }]),
		checks: [after("b", lang)("report", 0.25), after("b", lang)("report", 0.5), after("b", lang)("report", 0.75)],
		sounds: [
			[taps[0], "key", 0.7],
			[taps[1], "key", 0.7],
			[say.from, "typing", 0.35],
			[send, "key", 0.6],
			[grow[0], "key", 0.3],
			[grow[1], "key", 0.3],
			[press, "press", 0.45],
			[focus, "press", 0.35],
			[sayMore.from, "typing", 0.3],
			[sent, "key", 0.55],
			[notify, "answer", 0.3],
			[opened, "press", 0.35],
			[picked, "press", 0.35],
			[submit, "press", 0.4],
			[land + 0.1, "thud", 0.35],
		],
	};
}
