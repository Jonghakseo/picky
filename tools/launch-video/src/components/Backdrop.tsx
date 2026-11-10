import type { FC } from "react";
import { AbsoluteFill } from "remotion";
import { brand } from "../lib/brand";

/** The approved wallpaper with two slow glows, so a held frame is never fully still. */
export const Backdrop: FC<{ seconds: number }> = ({ seconds }) => {
	const [top, middle, bottom] = brand.wallpaper;
	const drift = (speed: number, phase: number) => Math.sin(seconds * speed + phase);
	return (
		<AbsoluteFill style={{ background: `linear-gradient(135deg, ${top} 0%, ${middle} 48%, ${bottom} 100%)` }}>
			<div
				style={{
					position: "absolute",
					width: 1300,
					height: 900,
					left: -260 + drift(0.21, 0) * 70,
					top: -320 + drift(0.17, 1.3) * 50,
					borderRadius: "50%",
					background: "radial-gradient(closest-side, rgba(255,255,255,0.34), rgba(255,255,255,0))",
				}}
			/>
			<div
				style={{
					position: "absolute",
					width: 1500,
					height: 1100,
					right: -420 + drift(0.15, 2.1) * 80,
					bottom: -520 + drift(0.19, 0.6) * 60,
					borderRadius: "50%",
					background: "radial-gradient(closest-side, rgba(15,40,140,0.55), rgba(15,40,140,0))",
				}}
			/>
		</AbsoluteFill>
	);
};
