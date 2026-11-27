import type { Lang } from "../lib/design";
import { ease } from "../lib/motion";
import { cam } from "./screen";
import { closing, point, type FilmSpec } from "./spec-kit";
import { at, cue } from "./timing";

// Film C, 회의록 쓰는 법: the user presses ‘기록 시작’ on the meeting in the dock; Picky records on
// the Mac with no bot in the room, writes the notes, and a chosen action item goes to a Pickle.

// Desktop points of the C shots (3840x2160 at 2x, C4-REPORT section 6, dock size L): the meeting
// room in Chrome on the left (0 to 1250; its call timer at (171, 122), its list of three on the
// right, 790 to 1010), the dock on the right (1716 to 1914), the meeting or Pickle card left of it
// (1260 to 1706), the hand-off window left of the card (888 to 1248).
const C = {
	// The meeting's row in the dock (257 to 295) and, while hovered, its ‘기록 시작’ (1831, 277).
	row: point(1790, 272),
	start: point(1830, 284),
	// Where the camera holds the dock: its rows from about the frame's middle up.
	dock: point(1800, 300),
	// Where the pointer presses a row: right of its words, left of its glyph.
	rowPress: point(1860, 290),
	// The room: its three tiles and ‘참석자 3명’ with the three names, no bot among them.
	room: point(720, 495),
	// The tiles and the list lower down, for bar 12: the header with its timer (y 105 to 140) stays out.
	tiles: point(640, 520),
	// Where the pointer rests between things: its tip just up and left of Picky's mark, which sits at
	// about (1680, 918) in every shot from `call` to `pickle-done`.
	rest: point(1652, 898),
	// The notes card (242 to 752): its summary (318 to 350), what was decided (360 to 400), the
	// five action items (477 to 661) and ‘피클에 맡기기…’ (1637, 431). Its ✕ sits on its corner.
	summary: point(1483, 320),
	decided: point(1483, 372),
	items: point(1483, 545),
	handOff: point(1637, 431),
	close: point(1702, 245),
	// The hand-off window: the checked third row (340), the folder, and ‘피클 하나에 1개 맡기기’.
	sheet: point(1068, 425),
	checked: point(912, 344),
	send: point(1169, 503),
	// The Pickle's card opened from the dock: its answer, the three lines cut down (1273 to 1617,
	// 520 to 723). The instruction above it, in English, runs down to about 498.
	answer: point(1445, 622),
};

// Lights (desktop points). The dock's top row (257 to 295): the meeting, and after the meeting card
// is closed the Pickle, which moves up into it. While the card is open the Pickle's row is the
// second (312 to 344). The handed item's row in the card (546 to 592).
const MEETING_ROW = { x: 1815, y: 276, w: 196, h: 42, radius: 10 };
const PICKLE_ROW = { x: 1815, y: 328, w: 196, h: 42, radius: 10 };
const ITEM_ROW = { x: 1483, y: 569, w: 430, h: 48, radius: 10 };

export function filmC(lang: Lang): FilmSpec {
	const record = cue("c", lang, "record").start; // bar 9
	const notes = cue("c", lang, "notes").start; // bar 13
	const handoff = cue("c", lang, "handoff").start; // bar 16
	const meanwhile = cue("c", lang, "meanwhile").start; // bar 21
	const ret = cue("c", lang, "end").start; // bar 23

	// Bars 6 to 8: the pointer comes off the room onto the meeting's row, which shows its buttons,
	// and presses ‘기록 시작’.
	const m = (seconds: number) => seconds - at(6);
	const upcoming = at(6, 1);
	const hover = at(6, 3);
	const press = at(7, 2);

	// Bars 9 to 12: the room's three; "Mac에서 바로 기록하니까요" on the recording row, its time running.
	const r = (seconds: number) => seconds - record;
	const onRow = at(10);
	const fourteen = at(10, 2);
	const twentyNine = at(11);

	// Bars 13 to 15: the notes row, pressed; the card's summary, what was decided, the action items.
	const n = (seconds: number) => seconds - notes;
	const open = at(13, 1);
	const summary = at(13, 1.5); // 요약 (24.77)
	const decided = at(13, 3); // 정한 것 (25.4)
	const items = at(14, 0.5); // 할 일이 정리돼 있어요 (26.24)

	// Bars 16 to 20.
	const h = (seconds: number) => seconds - handoff;
	const sheet = at(16, 1);
	const send = at(16, 3); // 맡겨요 (31.645)
	const carry = at(17, 1); // 회의 내용을 들고 가서 (32.52)
	const done = at(19); // after the line: the Pickle finished, and the item turns ‘끝남’ by itself
	const close = at(20); // the meeting card closed with its ✕

	// Bars 21 and 22.
	const w = (seconds: number) => seconds - meanwhile;

	return {
		backdrop: {
			from: at(2),
			to: at(6),
			shots: [{ at: 0, src: "blank" }],
			dim: 0.62,
			// The empty note, ‘회의록’ and the cursor under it, turned away under the chores.
			camera: [
				{ at: 0, value: cam(560, 300, 1.15, 0.8, 1260, 560) },
				{ at: at(5) - at(2), value: cam(550, 290, 1.2, 0.8, 1250, 550), easing: ease.out },
				{ at: at(6) - at(2), value: cam(520, 230, 1.5, 0.45, 1300, 440), easing: ease.inOut },
			],
		},
		mine: {
			from: at(6),
			to: at(9),
			shots: [
				{ at: 0, src: "call" },
				{ at: m(upcoming), src: "upcoming" },
				{ at: m(hover), src: "upcoming-hover" },
				{ at: m(press), src: "recording-1" },
			],
			camera: [
				// The room and the dock beside it, the meeting's row on the upper right.
				{ at: 0, value: cam(1380, 420, 1.25, 0.35, 1330, 430) },
				{ at: m(upcoming), value: cam(1400, 410, 1.3, 0.33, 1330, 430), easing: ease.out },
				// In on the row as the pointer reaches it: ‘기록 시작’ upper right, clear of the amber words.
				{ at: m(hover), value: cam(C.dock.x, C.dock.y, 2.5, 0.12, 1250, 450), easing: ease.inOut },
				{ at: m(press), value: cam(C.dock.x + 4, C.dock.y + 2, 2.58, 0.1, 1250, 450), easing: ease.out },
				// On: the recording row, its red mark and time, in its own light.
				{ at: m(at(8)), value: cam(C.dock.x + 6, C.dock.y, 2.64, 0.08, 1250, 450), easing: ease.out },
				// Bar 8 is the fill: the camera leans back and the cut lands on bar 9.
				{ at: m(at(9)), value: cam(1500, 360, 1.7, 0.35, 1300, 430), easing: ease.in },
			],
			pointer: [
				{ at: 0, value: C.rest },
				{ at: m(upcoming) + 0.1, value: C.rest },
				{ at: m(hover) - 0.05, value: C.row, easing: ease.inOut },
				{ at: m(hover) + 0.3, value: C.row },
				{ at: m(at(7)) + 0.2, value: C.start, easing: ease.inOut },
				{ at: m(press) + 0.1, value: C.start },
				// Off the row once it records, so the row shows its time, not its buttons.
				{ at: m(press) + 0.55, value: point(1790, 470), easing: ease.inOut },
				{ at: m(at(9)), value: C.rest, easing: ease.inOut },
			],
			spots: [{ from: m(press) + 0.3, to: m(at(9)) + 0.4, ...MEETING_ROW }],
			press,
		},
		segments: [
			{
				// "회의방에 봇은 안 불러요": the room's three tiles and ‘참석자 3명’, no bot. "Mac에서 바로
				// 기록하니까요": the dock's recording row, 00:04, 00:14, 00:29 on the beats. Bars 11 and 12:
				// the room's list and the recording row together. The room's call timer stays out of frame.
				from: record,
				to: notes,
				shots: [
					{ at: 0, src: "recording-1" },
					{ at: r(fourteen), src: "recording-2" },
					{ at: r(twentyNine), src: "recording-3" },
				],
				camera: [
					{ at: 0, value: cam(C.room.x, C.room.y, 1.6, 0.3, 1060, 528) },
					{ at: r(onRow) - 0.5, value: cam(C.room.x + 20, C.room.y - 4, 1.68, 0.26, 1060, 528), easing: ease.out },
					{ at: r(onRow) + 0.3, value: cam(C.dock.x, C.dock.y, 2.55, 0.1, 1250, 450), easing: ease.inOut },
					{ at: r(at(12)), value: cam(C.dock.x + 6, C.dock.y + 2, 2.66, 0.08, 1250, 450), easing: ease.out },
					// Bar 12: back in the room, where the meeting goes on; its header and timer stay above the frame.
					{ at: r(at(12)) + 0.7, value: cam(C.tiles.x, C.tiles.y, 1.55, 0.3, 960, 540), easing: ease.inOut },
					{ at: notes - record, value: cam(C.tiles.x + 20, C.tiles.y - 4, 1.62, 0.28, 960, 540), easing: ease.out },
				],
				spots: [{ from: r(onRow) + 0.1, to: r(at(12)) + 0.3, ...MEETING_ROW }],
				pointer: [{ at: 0, value: C.rest }],
			},
			{
				// "끝내면": the cut. The row, done: ‘할 일 5개 · 정리됐어요’. Pressed, the card: "요약", "정한 것",
				// "할 일이 정리돼 있어요". Then the pointer goes to ‘피클에 맡기기…’.
				from: notes,
				to: handoff,
				shots: [
					{ at: 0, src: "notes-dock" },
					{ at: n(open), src: "notes-card" },
				],
				camera: [
					{ at: 0, value: cam(C.dock.x, C.dock.y, 2.6, 0.1, 1250, 450) },
					{ at: n(open), value: cam(C.dock.x + 4, C.dock.y + 2, 2.66, 0.09, 1250, 450), easing: ease.out },
					{ at: n(summary) + 0.2, value: cam(C.summary.x, C.summary.y + 14, 2.45, 0.08, 1000, 400), easing: ease.inOut },
					{ at: n(decided) - 0.1, value: cam(C.summary.x + 4, C.summary.y + 16, 2.5, 0.07, 1000, 400), easing: ease.out },
					{ at: n(decided) + 0.3, value: cam(C.decided.x, C.decided.y + 6, 2.45, 0.07, 1000, 440), easing: ease.inOut },
					{ at: n(items) - 0.1, value: cam(C.decided.x + 4, C.decided.y + 8, 2.5, 0.06, 1000, 440), easing: ease.out },
					{ at: n(items) + 0.4, value: cam(C.items.x, C.items.y, 1.75, 0.08, 1000, 500), easing: ease.inOut },
					{ at: n(at(15, 1)), value: cam(C.items.x + 6, C.items.y - 10, 1.8, 0.07, 1000, 500), easing: ease.out },
					// The pointer goes up to ‘피클에 맡기기…’; the camera follows a little.
					{ at: handoff - notes, value: cam(C.handOff.x - 60, C.handOff.y + 40, 1.95, 0.08, 1100, 470), easing: ease.inOut },
				],
				spots: [{ from: 0.1, to: n(open), ...MEETING_ROW }],
				pointer: [
					{ at: 0, value: point(1760, 420) },
					{ at: n(open) - 0.05, value: C.rowPress, easing: ease.inOut },
					{ at: n(at(15)), value: C.rowPress },
					{ at: n(at(15, 2)), value: C.handOff, easing: ease.inOut },
				],
			},
			{
				// "할 일은 골라서 피클에게 맡겨요": the window, the third item checked, handed over. "회의 내용을
				// 들고 가서, 이어서 하더라고요": its ‘진행 중’ and the new Pickle in the dock. After the line the
				// Pickle finishes and the item, in the card left open, turns ‘끝남’ with its check on the
				// same frame the Pickle's row goes green: the two shots differ in nothing else. Bar 20: the
				// card closed with its ✕, which takes the meeting's row out of the dock and moves the
				// Pickle's up; the pointer goes on to it.
				from: handoff,
				to: meanwhile,
				shots: [
					{ at: 0, src: "notes-card" },
					{ at: h(sheet), src: "handoff-sheet" },
					{ at: h(send), src: "handoff-sent" },
					{ at: h(carry), src: "handoff-running" },
					{ at: h(done), src: "handoff-done" },
					{ at: h(close), src: "pickle-done" },
				],
				camera: [
					{ at: 0, value: cam(C.handOff.x - 60, C.handOff.y + 40, 1.95, 0.08, 1100, 470) },
					{ at: h(sheet), value: cam(C.handOff.x - 70, C.handOff.y + 40, 2.0, 0.08, 1100, 470), easing: ease.out },
					// The window: its checked row in the upper part, the first row's focus ring at the frame's top.
					{ at: h(sheet) + 0.4, value: cam(C.sheet.x, C.sheet.y, 2.15, 0.08, 980, 330), easing: ease.inOut },
					{ at: h(send), value: cam(C.sheet.x + 10, C.sheet.y + 2, 2.2, 0.07, 980, 330), easing: ease.out },
					// Handed over: the item's ‘진행 중’ and the new Pickle in the dock.
					{ at: h(send) + 0.5, value: cam(1700, 450, 1.85, 0.12, 1180, 460), easing: ease.inOut },
					{ at: h(at(17, 3)), value: cam(1690, 460, 1.9, 0.1, 1180, 460), easing: ease.out },
					// In on the item and, above it on the right, the Pickle that took it: the two lit together.
					{ at: h(at(18)) + 0.5, value: cam(1620, 480, 2.1, 0.08, 1140, 500), easing: ease.inOut },
					{ at: h(done), value: cam(1622, 482, 2.14, 0.07, 1140, 500), easing: ease.out },
					{ at: h(at(19, 2)), value: cam(1626, 484, 2.18, 0.06, 1140, 500), easing: ease.out },
					// Up to the dock, the card's ✕ beside it.
					{ at: h(close) - 0.15, value: cam(C.dock.x, C.dock.y, 2.6, 0.08, 1250, 450), easing: ease.inOut },
					{ at: meanwhile - handoff, value: cam(C.dock.x + 6, C.dock.y + 2, 2.68, 0.07, 1250, 450), easing: ease.out },
				],
				spots: [
					// The item and its Pickle through their change, then, after the card is closed, the
					// Pickle's row. The lights are out while the pointer goes to the ✕, so the press is not
					// made in the dark.
					{ from: h(at(18)) + 0.2, to: h(at(19, 2)) + 0.3, ...ITEM_ROW },
					{ from: h(at(18)) + 0.2, to: h(at(19, 2)) + 0.3, ...PICKLE_ROW },
					{ from: h(close) + 0.25, to: meanwhile - handoff + 0.4, ...MEETING_ROW },
				],
				pointer: [
					{ at: 0, value: C.handOff },
					{ at: h(sheet) + 0.15, value: C.handOff },
					// Over the item it keeps, then to the button.
					{ at: h(sheet) + 0.45, value: C.checked, easing: ease.inOut },
					{ at: h(send) - 0.4, value: C.checked },
					{ at: h(send) - 0.05, value: C.send, easing: ease.inOut },
					{ at: h(send) + 0.4, value: C.send },
					{ at: h(send) + 1.4, value: point(1200, 700), easing: ease.inOut },
					// It waits off the card until the item is done, then closes the card and goes to the Pickle's row.
					{ at: h(at(19, 2)), value: point(1200, 700) },
					{ at: h(close) - 0.1, value: C.close, easing: ease.inOut },
					{ at: h(close) + 0.35, value: C.close },
					{ at: h(at(20, 3.4)), value: C.rowPress, easing: ease.inOut },
				],
			},
			{
				// "그동안 저는요? 회의에 집중했어요.": the Pickle pressed, its card: the answer, the refund notice
				// cut to three lines. The instruction above it stays out of frame.
				from: meanwhile,
				to: ret,
				shots: [{ at: 0, src: "result" }],
				camera: [
					{ at: 0, value: cam(C.answer.x + 60, C.answer.y, 2.15, 0.12, 1020, 240) },
					{ at: w(at(21, 1.5)), value: cam(C.answer.x, C.answer.y, 2.38, 0.04, 960, 270), easing: ease.inOut },
					{ at: ret - meanwhile, value: cam(C.answer.x, C.answer.y + 2, 2.42, 0.03, 960, 270), easing: ease.out },
				],
				push: 0.002,
				pointer: [{ at: 0, value: C.rowPress }],
			},
		],
		closing: closing(ret, [{ at: 0, src: "after" }]),
		// 받아 적고 on the recording row; 정리하고 on the action items; 할 일 나눠 챙기고 when the item turns ‘끝남’.
		checks: [at(10, 1), at(14, 1), done],
		sounds: [
			[hover, "tick", 0.25],
			[press, "press", 0.6],
			[fourteen, "tick", 0.25],
			[twentyNine, "tick", 0.25],
			[open, "press", 0.35],
			[sheet, "press", 0.35],
			[send, "press", 0.45],
			[done, "tick", 0.4],
			[close, "press", 0.35],
			[meanwhile, "press", 0.35],
		],
	};
}
