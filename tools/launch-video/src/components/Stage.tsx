import type { FC, ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { color } from "../lib/design";

/** Film grain. Keeps the dark gradients from banding once the video is compressed. */
export const Grain: FC<{ opacity?: number }> = ({ opacity = 0.07 }) => (
	<AbsoluteFill style={{ mixBlendMode: "overlay", opacity, pointerEvents: "none" }}>
		<svg width="100%" height="100%">
			<filter id="grain">
				<feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="7" stitchTiles="stitch" />
				<feColorMatrix type="saturate" values="0" />
			</filter>
			<rect width="100%" height="100%" filter="url(#grain)" />
		</svg>
	</AbsoluteFill>
);

/** The dark room every scene plays in: ink, one blue light from the upper right. */
export const Stage: FC<{ children?: ReactNode; light?: number }> = ({ children, light = 1 }) => (
	<AbsoluteFill style={{ backgroundColor: color.ink }}>
		<AbsoluteFill
			style={{
				opacity: light,
				background: [
					"radial-gradient(1300px 900px at 82% 22%, rgba(37,99,235,0.30), rgba(37,99,235,0) 62%)",
					"radial-gradient(1000px 800px at 4% 108%, rgba(102,153,255,0.13), rgba(102,153,255,0) 60%)",
				].join(","),
			}}
		/>
		{children}
		<Grain />
	</AbsoluteFill>
);
