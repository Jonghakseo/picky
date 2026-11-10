import type { FC } from "react";
import { Composition } from "remotion";
import { Film, filmLength } from "./film/Film";
import { frame, type Lang } from "./lib/design";
import { loadFonts } from "./lib/fonts";

loadFonts();

const langs: readonly Lang[] = ["ko", "en"];
// Every value in the film is a function of seconds, so the 30 fps draft and
// the 60 fps master are the same film.
const rates = { Film: 60, Draft: 30 };

export const Root: FC = () => (
	<>
		{langs.flatMap((lang) =>
			Object.entries(rates).map(([name, fps]) => (
				<Composition
					key={`${name}-${lang}`}
					id={`${name}-${lang}`}
					component={Film}
					defaultProps={{ lang }}
					width={frame.width}
					height={frame.height}
					fps={fps}
					durationInFrames={filmLength * fps}
				/>
			)),
		)}
	</>
);
