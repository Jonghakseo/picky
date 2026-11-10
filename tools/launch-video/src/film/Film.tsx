import type { FC, ReactNode } from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useVideoConfig } from "remotion";
import type { Lang } from "../lib/design";
import { Case, ChapterCard, cases, chapters } from "./Cases";
import { End, Phone, Setup } from "./Closing";
import { Opening, Turn, openingLength, turnLength } from "./Opening";

// The 60 second film. Times are seconds; the bed (audio/cuts.json) is 120 BPM,
// so a bar is two seconds, and it changes at 0:08, 0:24, 0:40 and 0:52.
type Part = { at: number; length: number; node: (lang: Lang) => ReactNode };

const part = (at: number, length: number, node: Part["node"]): Part => ({ at, length, node });
const scene = (at: number, name: keyof typeof cases) =>
	part(at, cases[name].length, (lang) => <Case spec={cases[name]} lang={lang} />);

export const parts: readonly Part[] = [
	part(0, openingLength, (lang) => <Opening lang={lang} />),
	part(8, turnLength, (lang) => <Turn lang={lang} />),
	scene(10, "ask"),
	scene(18, "translate"),
	part(24, 1, (lang) => <ChapterCard chapter={chapters.haveItDone} lang={lang} length={1} />),
	scene(25, "app"),
	part(30, 1, (lang) => <ChapterCard chapter={chapters.handOff} lang={lang} length={1} />),
	scene(31, "pickle"),
	scene(36.5, "code"),
	scene(40, "meeting"),
	scene(45, "schedule"),
	part(48, 2, (lang) => <Phone lang={lang} length={2} />),
	scene(50, "alarm"),
	part(54, 2.5, (lang) => <Setup lang={lang} length={2.5} />),
	part(56.5, 3.5, (lang) => <End lang={lang} />),
];
export const filmLength = 60;

// Every sound sits on something that happens in the picture at that moment.
const sounds: readonly [at: number, name: string, volume?: number][] = [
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
	[18.0, "whip"],
	...[20.0, 20.25, 20.5, 20.75, 21.0, 21.25, 21.5].map((at): [number, string, number] => [at, "tick", 0.7]),
	[24.0, "thud"],
	[25.0, "whip"],
	[26.5, "press", 0.7],
	[27.7, "tick"],
	[28.3, "tick"],
	[28.6, "tick"],
	[29.0, "answer"],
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

export const Film: FC<{ lang: Lang }> = ({ lang }) => {
	const { fps } = useVideoConfig();
	const frames = (seconds: number) => Math.round(seconds * fps);
	return (
		<AbsoluteFill style={{ backgroundColor: "#05070E" }}>
			{parts.map((item) => (
				<Sequence key={item.at} from={frames(item.at)} durationInFrames={frames(item.length)}>
					{item.node(lang)}
				</Sequence>
			))}
			<Audio src={staticFile("audio/bed-60s.wav")} volume={0.7} />
			{sounds.map(([at, name, volume = 1], index) => (
				<Sequence key={index} from={frames(at)}>
					<Audio src={staticFile(`audio/sfx/${name}.wav`)} volume={volume} />
				</Sequence>
			))}
		</AbsoluteFill>
	);
};
