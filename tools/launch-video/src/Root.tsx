import type { FC } from "react";
import { Composition } from "remotion";
import { stage, type Lang } from "./lib/brand";
import { loadFonts } from "./lib/fonts";
import { Sample, sampleSeconds } from "./scenes/Sample";

loadFonts();

const fps = 60;
const langs: readonly Lang[] = ["ko", "en"];

export const Root: FC = () => (
	<>
		{langs.map((lang) => (
			<Composition
				key={lang}
				id={`Sample-${lang}`}
				component={Sample}
				defaultProps={{ lang }}
				width={stage.width}
				height={stage.height}
				fps={fps}
				durationInFrames={Math.round(sampleSeconds * fps)}
			/>
		))}
	</>
);
