import type { FC } from "react";
import { Composition } from "remotion";
import { Film, timelines } from "./film/Film";
import { frame, type Lang } from "./lib/design";
import { loadFonts } from "./lib/fonts";

loadFonts();

const langs: readonly Lang[] = ["ko", "en"];
// Every value in the film is a function of seconds, so a 30 fps draft and
// the 60 fps master are the same film.
const cuts: readonly [name: string, edit: keyof typeof timelines, fps: number][] = [
	["Film", "film", 60],
	["Draft", "film", 30],
	["Cut", "cut", 60],
	["CutDraft", "cut", 30],
	["Backdrop", "backdrop", 30],
];

export const Root: FC = () => (
	<>
		{langs.flatMap((lang) =>
			cuts.map(([name, edit, fps]) => (
				<Composition
					key={`${name}-${lang}`}
					id={`${name}-${lang}`}
					component={Film}
					defaultProps={{ lang, edit }}
					width={frame.width}
					height={frame.height}
					fps={fps}
					durationInFrames={Math.round(timelines[edit].length * fps)}
				/>
			)),
		)}
	</>
);
