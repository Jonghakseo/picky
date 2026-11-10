import type { FC } from "react";
import { Composition } from "remotion";
import { frame } from "./lib/design";
import { loadFonts } from "./lib/fonts";
import { Styleframes, styleframeCount } from "./styleframes/Styleframes";

loadFonts();

export const Root: FC = () => (
	<Composition
		id="Styleframes-ko"
		component={Styleframes}
		defaultProps={{ lang: "ko" as const }}
		width={frame.width}
		height={frame.height}
		fps={1}
		durationInFrames={styleframeCount}
	/>
);
