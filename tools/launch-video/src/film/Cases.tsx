import type { FC } from "react";
import { AbsoluteFill } from "remotion";
import { Stage } from "../components/Stage";
import { Display, Keycap, Keys } from "../components/Type";
import { color, frame, type Copy, type Lang } from "../lib/design";
import { ease, tween, type Keyframe } from "../lib/motion";
import { clock, copy } from "./copy";
import { Rise, Scrim, ScreenView, Whip, small, spoken, useSeconds, type Shot, type View } from "./kit";

export type Chapter = { index: string; verb: Copy };
export const chapters = {
	ask: { index: "01", verb: copy.ask },
	haveItDone: { index: "02", verb: copy.haveItDone },
	handOff: { index: "03", verb: copy.handOff },
} satisfies Record<string, Chapter>;

type Say = { text: Copy; from: number; to: number; until?: number };

export type CaseSpec = {
	length: number;
	chapter: Chapter;
	clock: Copy;
	/** What the user says, in amber. */
	say?: Say;
	/** A second thing they say later; it takes the first one's place. */
	sayNext?: Say;
	/** The one fact the case proves, in white. */
	fact?: { text: Copy; at: number; until?: number };
	/** Keys held while speaking. */
	keys?: { caps: readonly string[]; from: number; to: number };
	shots: readonly Shot[];
	camera: readonly Keyframe<View>[];
};

const quote = (text: string) => `“${text}”`;

/** A sentence whose letters appear as they are spoken; the layout is fixed from the start. */
const Spoken: FC<{ t: number; say: Say; lang: Lang; out: number }> = ({ t, say, lang, out }) => {
	const full = quote(say.text[lang]);
	const said = Array.from(spoken(full, t, say.from, say.to)).length;
	const leave = tween(t, out, out + 0.25, 0, 1, ease.in);
	return (
		<Display
			size={lang === "ko" ? 84 : 80}
			style={{
				color: color.amber,
				maxWidth: 1180,
				textWrap: "balance",
				opacity: 1 - leave,
				transform: `translateY(${-18 * leave}px)`,
			}}
		>
			{Array.from(full).map((letter, index) => (
				<span key={index} style={{ opacity: index < said ? 1 : 0 }}>
					{letter}
				</span>
			))}
		</Display>
	);
};

/**
 * `bare` leaves the words out: only the screen and its camera, for the backdrop loop
 * behind the site's own headline. `rate` below 1 plays the case slower.
 */
export const Case: FC<{ spec: CaseSpec; lang: Lang; bare?: boolean; rate?: number }> = ({
	spec,
	lang,
	bare = false,
	rate = 1,
}) => {
	const t = useSeconds() * rate;
	const end = spec.length - 0.3;
	const next = spec.sayNext;
	const first = spec.say;
	const showNext = next !== undefined && t >= next.from - 0.3;
	const factUntil = spec.fact?.until ?? end;
	return (
		<AbsoluteFill>
			<Stage light={0.8} />
			<Whip t={t} length={spec.length}>
				<ScreenView t={t} shots={spec.shots} camera={spec.camera} lang={lang} />
			</Whip>
			{bare ? null : <Scrim />}
			<div style={{ position: "absolute", left: frame.margin, bottom: 78, width: 1300, display: bare ? "none" : undefined }}>
				<Rise t={t} at={0.08} out={end}>
					<div style={{ ...small, display: "flex", alignItems: "center", gap: 18 }}>
						<span style={{ color: color.white }}>{spec.chapter.index}</span>
						<span style={{ width: 44, height: 2, background: color.line }} />
						<span style={{ color: color.white }}>{spec.chapter.verb[lang]}</span>
						<span style={{ color: color.faint }}>·</span>
						<span>{spec.clock[lang]}</span>
						{spec.keys ? (
							<Keys style={{ marginLeft: 14, opacity: tween(t, spec.keys.from - 0.15, spec.keys.from, 0, 1) }}>
								{spec.keys.caps.map((cap) => (
									<Keycap key={cap} held={t >= spec.keys!.from && t < spec.keys!.to} tone={color.amber}>
										{cap}
									</Keycap>
								))}
							</Keys>
						) : null}
					</div>
				</Rise>
				<div style={{ marginTop: 22, minHeight: lang === "ko" ? 90 : 86, position: "relative" }}>
					{first && !showNext ? (
						<Spoken t={t} say={first} lang={lang} out={first.until ?? (next ? next.from - 0.3 : end)} />
					) : null}
					{next && showNext ? <Spoken t={t} say={next} lang={lang} out={end} /> : null}
				</div>
				{spec.fact ? (
					<Rise t={t} at={spec.fact.at} out={factUntil} style={{ marginTop: first ? 18 : 0 }}>
						<Display
							size={first ? 44 : 76}
							style={{ fontWeight: first ? 600 : 800, letterSpacing: first ? "-0.02em" : "-0.028em" }}
						>
							{spec.fact.text[lang]}
						</Display>
					</Rise>
				) : null}
			</div>
		</AbsoluteFill>
	);
};

/** One beat of type alone when the film moves to the next verb. */
export const ChapterCard: FC<{ chapter: Chapter; lang: Lang; length: number }> = ({ chapter, lang, length }) => {
	const t = useSeconds();
	return (
		<Stage>
			<div
				style={{
					position: "absolute",
					left: frame.margin,
					top: 0,
					bottom: 0,
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					transform: `scale(${1 + 0.02 * t})`,
					transformOrigin: "0% 50%",
				}}
			>
				<Rise t={t} at={0} out={length - 0.22}>
					<div style={{ ...small, fontSize: 40, color: color.sky }}>{chapter.index}</div>
				</Rise>
				<Rise t={t} at={0.04} out={length - 0.2} easing={ease.drama}>
					<Display size={lang === "ko" ? 230 : 210}>{chapter.verb[lang]}</Display>
				</Rise>
			</div>
		</Stage>
	);
};

const v = (x: number, y: number, zoom: number, tilt = 0): View => ({ x, y, zoom, tilt });

// Camera positions are desktop points in the shots of tools/launch-video/public/shots/<lang>/.
// When a case is shot again with windows elsewhere, these numbers move with them.
export const cases = {
	ask: {
		length: 8,
		chapter: chapters.ask,
		clock: clock.ask,
		say: { text: copy.sayAsk, from: 0.8, to: 2.5 },
		fact: { text: copy.factAsk, at: 4.7 },
		keys: { caps: ["⌃", "⌥"], from: 0.5, to: 2.9 },
		shots: [
			{ at: 0, src: "ask-idle" },
			{ at: 0.6, src: "ask-listen" },
			{ at: 2.3, src: "ask-ink" },
			{ at: 2.65, src: "ask-ink-away" },
			{ at: 3.0, src: "ask-think" },
			{ at: 4.1, src: "ask-fly" },
			{ at: 4.25, src: "ask-answer" },
			{ at: 6.9, src: "ask-ring" },
		],
		camera: [
			{ at: 0, value: v(960, 540, 0.74, 1) },
			{ at: 1.2, value: v(945, 525, 0.79, 1), easing: ease.out },
			{ at: 2.4, value: v(700, 400, 1.3, 0.55) },
			{ at: 3.0, value: v(700, 402, 1.34, 0.5), easing: ease.out },
			{ at: 4.0, value: v(640, 440, 1.9, 0) },
			{ at: 8, value: v(650, 440, 1.97, 0), easing: ease.out },
		],
	},
	translate: {
		length: 6,
		chapter: chapters.haveItDone,
		clock: clock.translate,
		say: { text: copy.sayTranslate, from: 0.3, to: 1.5 },
		fact: { text: copy.factTranslate, at: 3.8 },
		shots: [
			{ at: 0, src: "tr-0" },
			{ at: 2.0, src: "tr-1" },
			{ at: 2.25, src: "tr-2" },
			{ at: 2.5, src: "tr-3" },
			{ at: 2.75, src: "tr-4" },
			{ at: 3.0, src: "tr-5" },
			{ at: 3.25, src: "tr-6" },
			{ at: 3.5, src: "tr-7" },
		],
		camera: [
			{ at: 0, value: v(960, 520, 0.84, 0.8) },
			{ at: 1.8, value: v(900, 510, 1.16, 0.25) },
			{ at: 6, value: v(885, 520, 1.28, 0), easing: ease.out },
		],
	},
	app: {
		length: 5,
		chapter: chapters.haveItDone,
		clock: clock.app,
		say: { text: copy.sayApp, from: 0.2, to: 1.3 },
		fact: { text: copy.factApp, at: 3.0 },
		shots: [
			{ at: 0, src: "app-0" },
			{ at: 1.5, src: "app-1" },
			{ at: 1.9, src: "app-2" },
			{ at: 2.3, src: "app-3" },
			{ at: 2.7, src: "app-4" },
			{ at: 3.0, src: "app-5" },
			{ at: 3.3, src: "app-6" },
			{ at: 3.6, src: "app-7" },
			{ at: 4.0, src: "app-8" },
		],
		camera: [
			{ at: 0, value: v(430, 300, 1.45, 0.35) },
			{ at: 1.0, value: v(440, 300, 1.5, 0.3), easing: ease.out },
			{ at: 1.9, value: v(1380, 330, 1.42, 0) },
			{ at: 5, value: v(1395, 335, 1.55, 0), easing: ease.out },
		],
	},
	pickle: {
		length: 5.5,
		chapter: chapters.handOff,
		clock: clock.pickle,
		say: { text: copy.sayPickle, from: 0.2, to: 1.2 },
		sayNext: { text: copy.sayFollowUp, from: 4.0, to: 4.5 },
		fact: { text: copy.factPickle, at: 2.0, until: 3.6 },
		shots: [
			{ at: 0, src: "pk-writing-running" },
			{ at: 1.2, src: "pk-dock-open" },
			{ at: 2.6, src: "pk-report" },
			{ at: 4.0, src: "pk-followup-typed" },
			{ at: 4.8, src: "pk-followup-done" },
		],
		camera: [
			{ at: 0, value: v(1050, 430, 0.8, 0.9) },
			{ at: 1.0, value: v(1060, 430, 0.84, 0.85), easing: ease.out },
			{ at: 1.8, value: v(1826, 330, 2.15, 0) },
			{ at: 2.5, value: v(1826, 330, 2.22, 0), easing: ease.out },
			{ at: 3.2, value: v(1200, 500, 1.3, 0) },
			{ at: 3.9, value: v(1205, 505, 1.33, 0), easing: ease.out },
			{ at: 4.5, value: v(1510, 640, 1.75, 0) },
			{ at: 5.5, value: v(1510, 470, 1.7, 0) },
		],
	},
	code: {
		length: 3.5,
		chapter: chapters.handOff,
		clock: clock.code,
		say: { text: copy.sayCode, from: 0.15, to: 0.95 },
		fact: { text: copy.factCode, at: 1.8 },
		shots: [
			{ at: 0, src: "code-card" },
			{ at: 1.1, src: "code-review" },
			{ at: 2.0, src: "code-comment-open" },
			{ at: 2.25, src: "code-comment-typed" },
			{ at: 2.6, src: "code-comment-added" },
		],
		camera: [
			{ at: 0, value: v(1515, 500, 1.7, 0.3) },
			{ at: 0.9, value: v(1515, 505, 1.76, 0.25), easing: ease.out },
			{ at: 1.6, value: v(960, 450, 1.25, 0) },
			{ at: 3.5, value: v(1060, 500, 1.7, 0) },
		],
	},
	meeting: {
		length: 5,
		chapter: chapters.handOff,
		clock: clock.meeting,
		fact: { text: copy.factMeeting, at: 0.3 },
		shots: [
			{ at: 0, src: "meet-recording" },
			{ at: 1.5, src: "meet-notes" },
			{ at: 3.4, src: "meet-handoff" },
		],
		camera: [
			{ at: 0, value: v(1826, 330, 2.12, 0.15) },
			{ at: 1.3, value: v(1826, 330, 2.22, 0.1), easing: ease.out },
			{ at: 2.1, value: v(1646, 470, 1.8, 0) },
			{ at: 3.3, value: v(1646, 475, 1.86, 0), easing: ease.out },
			{ at: 4.0, value: v(1440, 380, 1.65, 0) },
			{ at: 5, value: v(1440, 380, 1.7, 0), easing: ease.out },
		],
	},
	schedule: {
		length: 3,
		chapter: chapters.handOff,
		clock: clock.schedule,
		say: { text: copy.saySchedule, from: 0.1, to: 0.9 },
		fact: { text: copy.factSchedule, at: 1.6 },
		shots: [
			{ at: 0, src: "sch-conv" },
			{ at: 1.1, src: "sch-calendar" },
			{ at: 2.1, src: "inbox-page" },
		],
		camera: [
			{ at: 0, value: v(1055, 780, 1.66, 0.1) },
			{ at: 1.0, value: v(1055, 780, 1.7, 0.08), easing: ease.out },
			{ at: 1.5, value: v(1060, 850, 1.95, 0) },
			{ at: 2.0, value: v(1060, 850, 2.0, 0), easing: ease.out },
			{ at: 2.5, value: v(1100, 400, 1.66, 0) },
			{ at: 3, value: v(1100, 400, 1.7, 0), easing: ease.out },
		],
	},
	alarm: {
		length: 4,
		chapter: chapters.handOff,
		clock: clock.alarm,
		say: { text: copy.sayAlarm, from: 0.1, to: 1.0, until: 1.75 },
		shots: [
			{ at: 0, src: "alarm-before" },
			{ at: 2.0, src: "alarm-ring" },
			{ at: 2.3, src: "alarm-open" },
		],
		camera: [
			{ at: 0, value: v(1780, 200, 1.9, 0.3) },
			{ at: 1.8, value: v(1786, 205, 1.98, 0.25), easing: ease.out },
			{ at: 2.3, value: v(1826, 345, 2.1, 0), easing: ease.drama },
			{ at: 4, value: v(1826, 345, 2.22, 0), easing: ease.out },
		],
	},
} satisfies Record<string, CaseSpec>;

// The 20 second cut: the first case told in four seconds, then four more as one glance each.
export const cutCases = {
	ask: {
		length: 4,
		chapter: chapters.ask,
		clock: clock.ask,
		say: { text: copy.sayAsk, from: 0.3, to: 1.3 },
		fact: { text: copy.factAsk, at: 2.4 },
		keys: { caps: ["⌃", "⌥"], from: 0.2, to: 1.5 },
		shots: [
			{ at: 0, src: "ask-idle" },
			{ at: 0.3, src: "ask-listen" },
			{ at: 1.1, src: "ask-ink" },
			{ at: 1.35, src: "ask-ink-away" },
			{ at: 1.55, src: "ask-think" },
			{ at: 1.95, src: "ask-fly" },
			{ at: 2.05, src: "ask-answer" },
			{ at: 3.4, src: "ask-ring" },
		],
		camera: [
			{ at: 0, value: v(960, 540, 0.74, 1) },
			{ at: 0.6, value: v(945, 525, 0.79, 1), easing: ease.out },
			{ at: 1.2, value: v(700, 400, 1.3, 0.55) },
			{ at: 1.5, value: v(700, 402, 1.34, 0.5), easing: ease.out },
			{ at: 2.0, value: v(640, 440, 1.9, 0) },
			{ at: 4, value: v(650, 440, 1.97, 0), easing: ease.out },
		],
	},
	translate: {
		length: 1.5,
		chapter: chapters.haveItDone,
		clock: clock.translate,
		say: { text: copy.sayTranslate, from: 0.05, to: 0.45 },
		shots: [
			{ at: 0, src: "tr-0" },
			{ at: 0.45, src: "tr-2" },
			{ at: 0.6, src: "tr-4" },
			{ at: 0.75, src: "tr-6" },
			{ at: 0.9, src: "tr-7" },
		],
		camera: [
			{ at: 0, value: v(900, 510, 1.16, 0.25) },
			{ at: 1.5, value: v(885, 520, 1.28, 0), easing: ease.out },
		],
	},
	app: {
		length: 1.5,
		chapter: chapters.haveItDone,
		clock: clock.app,
		say: { text: copy.sayApp, from: 0.05, to: 0.45 },
		shots: [
			{ at: 0, src: "app-3" },
			{ at: 0.45, src: "app-4" },
			{ at: 0.7, src: "app-6" },
			{ at: 0.95, src: "app-7" },
			{ at: 1.15, src: "app-8" },
		],
		camera: [
			{ at: 0, value: v(1380, 330, 1.42, 0) },
			{ at: 1.5, value: v(1395, 335, 1.55, 0), easing: ease.out },
		],
	},
	pickle: {
		length: 1.5,
		chapter: chapters.handOff,
		clock: clock.pickle,
		say: { text: copy.sayPickle, from: 0.05, to: 0.45 },
		shots: [
			{ at: 0, src: "pk-dock-open" },
			{ at: 0.6, src: "pk-report" },
		],
		camera: [
			{ at: 0, value: v(1826, 330, 2.15, 0) },
			{ at: 0.45, value: v(1826, 330, 2.2, 0), easing: ease.out },
			{ at: 0.9, value: v(1200, 500, 1.3, 0) },
			{ at: 1.5, value: v(1205, 505, 1.33, 0), easing: ease.out },
		],
	},
	meeting: {
		length: 1.5,
		chapter: chapters.handOff,
		clock: clock.meeting,
		fact: { text: copy.factMeeting, at: 0.05 },
		shots: [
			{ at: 0, src: "meet-recording" },
			{ at: 0.5, src: "meet-notes" },
		],
		camera: [
			{ at: 0, value: v(1826, 330, 2.12, 0.15) },
			{ at: 0.4, value: v(1826, 330, 2.2, 0.1), easing: ease.out },
			{ at: 0.9, value: v(1646, 470, 1.8, 0) },
			{ at: 1.5, value: v(1646, 475, 1.86, 0), easing: ease.out },
		],
	},
} satisfies Record<string, CaseSpec>;
