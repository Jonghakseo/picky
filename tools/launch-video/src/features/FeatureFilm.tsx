import type { FC } from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { Stage } from "../components/Stage";
import { color, frame, type Lang } from "../lib/design";
import { ease, track, tween } from "../lib/motion";
import { Whip } from "../film/kit";
import { ChoreList } from "./ChoreList";
import { download } from "./copy";
import { AnswerCard, HeldKeys, MINE_BOTTOM, MINE_SIZE, MineWords, Pressed, Said, Title, TitleReturn, mineSize } from "./scenes";
import { Pointer, Screen, Spotlight } from "./screen";
import { filmSpec, type Segment, type Sound } from "./spec";
import { BEAT, LENGTH, VOICE_RATE, at, cue, cueSheet, duck, snap, spokenLines, words, type FilmId } from "./timing";

export const featureLength = LENGTH;

// The bed's level with no voice over it, and under a line. The draft lands near -16 LUFS;
// studio/feature.sh brings the master to -14 like the launch film.
const MUSIC_UP = 1.25;
const MUSIC_UNDER = 0.4;
const VOICE = 1.55;

const nearestBeat = (seconds: number) => Math.round(seconds / BEAT) * BEAT;

/**
 * One stretch of screen, whipped in on its first frame and out on its last. A segment with a
 * `scene` draws that in place of the screen; `over` is drawn on top of either, off the desktop.
 */
const ScreenPart: FC<{ t: number; part: Segment; folder: string; lang: Lang; enter?: boolean; exit?: boolean }> = ({
	t,
	part,
	folder,
	lang,
	enter = true,
	exit = true,
}) => {
	const local = t - part.from;
	const length = part.to - part.from;
	const pointer = part.pointer ? track(local, part.pointer) : undefined;
	const Scene = part.scene;
	const Over = part.over;
	return (
		<Whip t={local} length={length} enter={enter} exit={exit}>
			{Scene ? (
				<Scene t={local} length={length} lang={lang} />
			) : (
				<Screen t={local} camera={part.camera} shots={part.shots} folder={folder} dim={part.dim} push={part.push}>
					{pointer ? <Pointer x={pointer.x} y={pointer.y} /> : null}
					{part.spots ? <Spotlight t={local} spots={part.spots} /> : null}
				</Screen>
			)}
			{Over ? <Over t={local} length={length} lang={lang} /> : null}
		</Whip>
	);
};

export const FeatureFilm: FC<{ film: FilmId; lang: Lang }> = ({ film, lang }) => {
	const { fps } = useVideoConfig();
	const t = useCurrentFrame() / fps;
	const text = words(film, lang);
	const spec = filmSpec(film, lang);
	const folder = `${lang}/features/${film}`;
	const title = cue(film, lang, "title");
	const chores = cue(film, lang, "chores");
	const turn = cue(film, lang, "turn");
	const titleAppear = (title.words ?? []).map((word) => snap(word.at));
	const appear = (chores.groups ?? []).map(snap);
	// "이건 이제 Picky의 일이에요", "That's Picky's job now": the rows turn on the beat nearest the doer's name.
	const named = turn.words?.find((word) => word.text?.includes(text.doer)) ?? turn.words?.[2];
	const handOver = nearestBeat(named?.at ?? turn.start + 1);
	// "제 일은 이 한마디": they fold into the checklist on the beat nearest that sentence.
	const fold = nearestBeat(turn.phrases?.[1]?.at ?? turn.start + 2.3);
	const back = cue(film, lang, "end").start;
	const answerAt = at(25);
	const lines = spokenLines(film, lang);

	const sounds: Sound[] = [
		...appear.map((when): Sound => [when, "tick", 0.35]),
		[handOver, "press", 0.45],
		...[1, 2].map((n): Sound => [handOver + (n * BEAT) / 2, "tick", 0.3]),
		[fold, "whip", 0.22],
		[at(6), "whip", 0.4],
		...spec.segments.map((part): Sound => [part.from, "whip", 0.4]),
		...spec.checks.filter(Number.isFinite).map((when): Sound => [when, "done", 0.35]),
		[back, "thud", 0.5],
		[answerAt, "logo", 0.8],
		...spec.sounds,
	];

	const mine = spec.mine;
	const mineT = t - mine.from;
	let scene: React.ReactNode = null;
	if (t < at(2)) {
		scene = (
			<Stage>
				<div style={{ position: "absolute", left: frame.margin, top: 0, bottom: 0, display: "flex", alignItems: "center" }}>
					<div style={{ transform: `scale(${1 + 0.014 * t})`, transformOrigin: "0% 50%" }}>
						<Title t={t} text={text.title} appear={titleAppear} out={at(2) - 0.3} />
					</div>
				</div>
			</Stage>
		);
	} else if (t < at(6)) {
		// Bars 2 to 5: the screen where the chores happen, dark and turned away under the words.
		const lift = tween(t, spec.backdrop.from, spec.backdrop.from + 0.7, 0, 1, ease.out);
		// After the fold the screen comes forward: "제 일은 이 한마디" points at it.
		const forward = tween(t, fold, at(6), 0, 1, ease.inOut);
		const dim = (spec.backdrop.dim ?? 0) * (1 - 0.6 * forward);
		scene = (
			<Stage light={0.7}>
				<AbsoluteFill style={{ transform: `translateX(${(1 - lift) * 220}px)`, opacity: lift }}>
					<ScreenPart t={t} part={{ ...spec.backdrop, dim }} folder={folder} lang={lang} enter={false} />
				</AbsoluteFill>
				<AbsoluteFill
					style={{
						opacity: 1 - 0.55 * forward,
						background: "linear-gradient(to right, rgba(5,7,14,0.86) 0%, rgba(5,7,14,0.55) 45%, rgba(5,7,14,0.1) 80%)",
					}}
				/>
			</Stage>
		);
	} else if (t < at(9)) {
		const pressAt = mine.press;
		const pointerTravel = pressAt === undefined ? 0 : tween(t, pressAt - 0.7, pressAt - 0.05, 0, 1, ease.inOut);
		// The name's line sits on MINE_BOTTOM.
		const nameMiddle = frame.height - MINE_BOTTOM - MINE_SIZE * 0.55;
		const landX = frame.margin + MINE_SIZE * 2.4;
		const landY = nameMiddle - 6;
		scene = (
			<Stage light={0.8}>
				<ScreenPart t={t} part={mine} folder={folder} lang={lang} />
				<MineWords>
					{mine.keys ? (
						<div style={{ marginBottom: 30 }}>
							<HeldKeys t={t} caps={mine.keys.caps} from={mine.keys.from} to={mine.keys.to} taps={mine.keys.taps} show={mine.from + 0.1} />
						</div>
					) : null}
					{text.say && mine.say ? (
						<Said t={t} text={text.say} from={mine.say.from} to={mine.say.to} out={at(9) - 0.35} size={mineSize(`“${text.say}”`, 2)} />
					) : null}
					{text.press && pressAt !== undefined ? (
						<Pressed t={t} name={text.press} at={mine.from + 0.05} press={pressAt} />
					) : null}
				</MineWords>
				{pressAt !== undefined && !mine.pointer ? (
					<div style={{ position: "absolute", inset: 0, opacity: tween(mineT, 0.2, 0.5, 0, 1) }}>
						{/* It lands in the middle of the name, which stands for the button. A film that moves the
						    user's pointer on its own screen (C, D) presses the real control there instead: two
						    pointers at once read as two people. */}
						<Pointer x={1040 - (1040 - landX) * pointerTravel} y={1000 - (1000 - landY) * pointerTravel} size={44} />
					</div>
				) : null}
			</Stage>
		);
	} else if (t < back) {
		const sayMore = spec.sayMore;
		scene = (
			<Stage light={0.8}>
				{spec.segments.map((part) =>
					t >= part.from && t < part.to ? <ScreenPart key={part.from} t={t} part={part} folder={folder} lang={lang} /> : null,
				)}
				{sayMore && text.sayMore && t >= sayMore.from - 0.2 && t < sayMore.out + 0.3 ? (
					<MineWords>
						<Said t={t} text={text.sayMore} from={sayMore.from} to={sayMore.to} out={sayMore.out} size={mineSize(`“${text.sayMore}”`, 2)} />
					</MineWords>
				) : null}
			</Stage>
		);
	} else if (t < answerAt) {
		scene = (
			<TitleReturn t={t - back} text={text.title} fill={at(24) - back}>
				<ScreenPart t={t} part={spec.closing} folder={folder} lang={lang} exit={false} />
			</TitleReturn>
		);
	} else {
		scene = (
			<AnswerCard t={t - answerAt} title={text.title} answer={text.answer} download={download[lang]} />
		);
	}

	const voice = cueSheet(lang).voice;
	const frames = (seconds: number) => Math.round(seconds * fps);
	return (
		<AbsoluteFill style={{ backgroundColor: color.ink }}>
			{scene}
			{t >= at(2) && t < back ? (
				<ChoreList
					t={t}
					chores={text.chores}
					doer={text.doer}
					appear={appear}
					handOver={handOver}
					fold={fold}
					checks={spec.checks}
					leave={back - 0.3}
				/>
			) : null}
			<Audio
				src={staticFile("audio/close-up-24bar.wav")}
				volume={(f) => MUSIC_UP + (MUSIC_UNDER - MUSIC_UP) * duck(f / fps, lines)}
			/>
			{lines.map((line) => (
				<Sequence key={line.id} from={frames(line.start)} layout="none">
					<Audio
						src={staticFile(`audio/narration/${lang}/${voice}/${film}-${line.id}.mp3`)}
						volume={VOICE}
						playbackRate={VOICE_RATE}
					/>
				</Sequence>
			))}
			{sounds.map(([when, name, volume = 1], index) => (
				<Sequence key={index} from={frames(when)} layout="none">
					<Audio src={staticFile(`audio/sfx/${name}.wav`)} volume={volume} />
				</Sequence>
			))}
		</AbsoluteFill>
	);
};
