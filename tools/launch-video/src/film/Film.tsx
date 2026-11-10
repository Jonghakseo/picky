import type { FC, ReactNode } from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useVideoConfig } from "remotion";
import type { Lang } from "../lib/design";
import { Case, ChapterCard, cases, chapters, cutCases, type CaseSpec } from "./Cases";
import { End, Phone, Setup } from "./Closing";
import { Opening, Turn, openingLength, turnLength } from "./Opening";

// Times are seconds; the beds (audio/cuts.json) are 120 BPM, so a bar is two seconds.
type Part = { at: number; length: number; node: (lang: Lang) => ReactNode };
type Sound = readonly [at: number, name: string, volume?: number, length?: number];
export type Timeline = { length: number; bed?: string; parts: readonly Part[]; sounds: readonly Sound[] };

const part = (at: number, length: number, node: Part["node"]): Part => ({ at, length, node });
/** `rate` plays a case faster or slower so it fills the bars it is given. */
const scene = (at: number, spec: CaseSpec, rate = 1) =>
	part(at, spec.length / rate, (lang) => <Case spec={spec} lang={lang} rate={rate} />);

// The 60 second film. The bed changes at 0:08, 0:24, 0:40 and 0:52.
const parts: readonly Part[] = [
	part(0, openingLength, (lang) => <Opening lang={lang} />),
	part(8, turnLength, (lang) => <Turn lang={lang} />),
	scene(10, cases.ask),
	// "Show this page in ..." is a request, not a question, so the second verb starts here.
	// The translation plays in five seconds and the app case in six, so the app case, where
	// Picky does the work itself, begins on the bed's lift at 0:24.
	part(18, 1, (lang) => <ChapterCard chapter={chapters.haveItDone} lang={lang} length={1} />),
	scene(19, cases.translate, 6 / 5),
	scene(24, cases.app, 5 / 6),
	part(30, 1, (lang) => <ChapterCard chapter={chapters.handOff} lang={lang} length={1} />),
	scene(31, cases.pickle),
	scene(36.5, cases.code),
	scene(40, cases.meeting),
	scene(45, cases.schedule),
	part(48, 2, (lang) => <Phone lang={lang} length={2} />),
	scene(50, cases.alarm),
	part(54, 2.5, (lang) => <Setup lang={lang} length={2.5} />),
	part(56.5, 3.5, (lang) => <End lang={lang} />),
];
// Every sound sits on something that happens in the picture at that moment.
const sounds: readonly Sound[] = [
	[0.3, "press"],
	[1.95, "shutter"],
	[2.8, "press"],
	[2.97, "thud"],
	[4.65, "typing"],
	[6.55, "key", 0.8],
	[6.68, "key", 0.8],
	[6.81, "key", 0.8],
	[10.0, "whip"],
	[10.5, "press"],
	[14.2, "answer"],
	[18.0, "thud"],
	[19.0, "whip"],
	// The translation's seven steps, at the case's 2.0 to 3.5 s played at 6/5.
	...[2.0, 2.25, 2.5, 2.75, 3.0, 3.25, 3.5].map((t): [number, string, number] => [19 + (t * 5) / 6, "tick", 0.7]),
	[24.0, "whip"],
	// The app case's cues at 1.5, 2.7, 3.3, 3.6 and 4.0 s, played at 5/6.
	[24 + 1.5 * 1.2, "press", 0.7],
	[24 + 2.7 * 1.2, "tick"],
	[24 + 3.3 * 1.2, "tick"],
	[24 + 3.6 * 1.2, "tick"],
	[24 + 4.0 * 1.2, "answer"],
	[30.0, "thud"],
	[31.0, "whip"],
	[33.6, "done"],
	[35.0, "key"],
	[35.8, "tick"],
	[36.5, "whip"],
	[38.5, "key"],
	[39.1, "tick"],
	[40.0, "whip"],
	[41.5, "done"],
	[43.4, "tick"],
	[45.0, "whip"],
	[46.1, "tick"],
	[47.1, "tick"],
	[48.0, "whip"],
	[50.0, "whip"],
	[52.05, "alarm"],
	[54.1, "tick"],
	[54.35, "tick"],
	[54.6, "tick"],
	[56.5, "logo"],
];

export const film: Timeline = { length: 60, bed: "bed-60s", parts, sounds };

// The 20 second cut. Its bed drops at 0:04, changes at 0:08, and plays the track's last hit at 0:16.
export const cut: Timeline = {
	length: 20,
	bed: "bed-20s",
	parts: [
		part(0, 4, (lang) => <Opening lang={lang} rate={2} />),
		part(4, turnLength, (lang) => <Turn lang={lang} />),
		scene(6, cutCases.ask),
		scene(10, cutCases.translate),
		scene(11.5, cutCases.app),
		scene(13, cutCases.pickle),
		scene(14.5, cutCases.meeting),
		part(16, 4, (lang) => <End lang={lang} />),
	],
	sounds: [
		[0.15, "press"],
		[0.98, "shutter"],
		[1.4, "press"],
		[1.49, "thud"],
		[2.33, "typing", 1, 0.9],
		[3.28, "key", 0.8],
		[3.34, "key", 0.8],
		[3.41, "key", 0.8],
		[6.0, "whip"],
		[6.2, "press"],
		[8.05, "answer"],
		[10.0, "whip"],
		[10.45, "tick", 0.7],
		[10.6, "tick", 0.7],
		[10.75, "tick", 0.7],
		[11.5, "whip"],
		[11.95, "tick"],
		[12.2, "tick"],
		[12.45, "tick"],
		[13.0, "whip"],
		[13.6, "done"],
		[14.5, "whip"],
		[15.0, "tick"],
		[16.0, "logo"],
	],
};

// The backdrop: every case's screen with no words and no sound, slowed down, for the site's
// first screen, where the page's own headline sits on top. The last case whips into the
// first, so it loops.
const backdropRate = 0.75;
const backdropCases = [cases.ask, cases.translate, cases.app, cases.pickle, cases.code, cases.meeting, cases.schedule, cases.alarm];
const backdropParts = backdropCases.reduce<Part[]>((list, spec) => {
	const last = list.at(-1);
	const at = last ? last.at + last.length : 0;
	return [...list, part(at, spec.length / backdropRate, (lang) => <Case spec={spec} lang={lang} bare rate={backdropRate} />)];
}, []);
export const backdrop: Timeline = {
	length: backdropParts.reduce((sum, item) => sum + item.length, 0),
	parts: backdropParts,
	sounds: [],
};

export const timelines = { film, cut, backdrop } satisfies Record<string, Timeline>;

/** `edit` is a name, not the timeline itself: composition props have to survive serialization. */
export const Film: FC<{ lang: Lang; edit: keyof typeof timelines }> = ({ lang, edit }) => {
	const timeline = timelines[edit];
	const { fps } = useVideoConfig();
	const frames = (seconds: number) => Math.round(seconds * fps);
	return (
		<AbsoluteFill style={{ backgroundColor: "#05070E" }}>
			{timeline.parts.map((item) => (
				<Sequence key={item.at} from={frames(item.at)} durationInFrames={frames(item.length)}>
					{item.node(lang)}
				</Sequence>
			))}
			{timeline.bed ? <Audio src={staticFile(`audio/${timeline.bed}.wav`)} volume={0.7} /> : null}
			{timeline.sounds.map(([at, name, volume = 1, length], index) => (
				<Sequence key={index} from={frames(at)} durationInFrames={length === undefined ? undefined : frames(length)}>
					<Audio src={staticFile(`audio/sfx/${name}.wav`)} volume={volume} />
				</Sequence>
			))}
		</AbsoluteFill>
	);
};
