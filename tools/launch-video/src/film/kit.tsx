import type { CSSProperties, FC, ReactNode } from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { color, font, frame } from "../lib/design";
import { ease, tween, track, type EasingFn, type Keyframe } from "../lib/motion";

/** Seconds since the enclosing Sequence began. */
export function useSeconds(): number {
	return useCurrentFrame() / useVideoConfig().fps;
}

/** Text that comes up from behind its own baseline and, at `out`, leaves through the top. */
export const Rise: FC<{
	t: number;
	at: number;
	out?: number;
	easing?: EasingFn;
	children: ReactNode;
	style?: CSSProperties;
}> = ({ t, at, out, easing = ease.out, children, style }) => {
	const arrive = tween(t, at, at + 0.55, 0, 1, easing);
	const leave = out === undefined ? 0 : tween(t, out, out + 0.28, 0, 1, ease.in);
	return (
		<div style={{ overflow: "hidden", paddingBottom: "0.14em", marginBottom: "-0.14em", ...style }}>
			<div
				style={{
					transform: `translateY(${(1 - arrive) * 108 - leave * 108}%)`,
					opacity: t < at ? 0 : 1,
				}}
			>
				{children}
			</div>
		</div>
	);
};

/** How much of a sentence has been said by now, at a steady speaking pace. */
export function spoken(text: string, t: number, from: number, to: number): string {
	const letters = Array.from(text);
	return letters.slice(0, Math.round(tween(t, from, to, 0, letters.length, (x) => x))).join("");
}

export type View = { x: number; y: number; zoom: number; tilt: number };
export type Shot = { at: number; src: string };

/**
 * Real 4K shots of one desktop behind a camera. The camera looks at a point of
 * the desktop (in its 1920x1080 points) and holds it at `anchor` in the frame;
 * `tilt` turns the screen away like a display seen from the left. A later shot
 * replaces the one before it over a tenth of a second. Children sit in desktop
 * points, so they stay pinned to the UI.
 */
export const ScreenView: FC<{
	t: number;
	shots: readonly Shot[];
	camera: readonly Keyframe<View>[];
	anchor?: { x: number; y: number };
	lang: string;
	children?: ReactNode;
}> = ({ t, shots, camera, anchor = { x: 1180, y: 410 }, lang, children }) => {
	const view = track(t, camera);
	const zoom = view.zoom * (1 + 0.004 * t);
	let current = 0;
	shots.forEach((shot, index) => {
		if (t >= shot.at) current = index;
	});
	const visible = shots.slice(Math.max(0, current - 1), current + 1);
	return (
		<AbsoluteFill style={{ perspective: 2600, perspectiveOrigin: `${anchor.x}px ${anchor.y}px` }}>
			<div
				style={{
					position: "absolute",
					width: frame.width,
					height: frame.height,
					transformOrigin: `${view.x}px ${view.y}px`,
					transform: `translate(${anchor.x - view.x}px, ${anchor.y - view.y}px) rotateY(${-15 * view.tilt}deg) rotateX(${4 * view.tilt}deg) scale(${zoom})`,
					borderRadius: 18,
					overflow: "hidden",
					boxShadow:
						"0 0 0 1px rgba(244,246,255,0.14), 0 70px 180px rgba(37,99,235,0.38), 0 30px 80px rgba(0,0,0,0.55)",
				}}
			>
				{visible.map((shot) => (
					<Img
						key={shot.src}
						src={staticFile(`shots/${lang}/${shot.src}.png`)}
						style={{
							position: "absolute",
							width: frame.width,
							height: frame.height,
							opacity: shot === shots[0] ? 1 : tween(t, shot.at, shot.at + 0.1, 0, 1),
						}}
					/>
				))}
				{children}
			</div>
		</AbsoluteFill>
	);
};

/** Darkness under the words, so type holds over a bright screen. */
export const Scrim: FC<{ strength?: number }> = ({ strength = 1 }) => (
	<AbsoluteFill
		style={{
			opacity: strength,
			background: [
				"linear-gradient(to top, rgba(5,7,14,0.97) 0%, rgba(5,7,14,0.93) 24%, rgba(5,7,14,0.55) 40%, rgba(5,7,14,0) 56%)",
				"radial-gradient(1500px 900px at 0% 100%, rgba(5,7,14,0.9) 30%, rgba(5,7,14,0) 75%)",
			].join(","),
		}}
	/>
);

/** A cut that moves: the layer arrives from the right and leaves to the left, smeared by speed. */
export const Whip: FC<{ t: number; length: number; children: ReactNode; enter?: boolean; exit?: boolean }> = ({
	t,
	length,
	children,
	enter = true,
	exit = true,
}) => {
	const arrive = enter ? tween(t, 0, 0.34, 1, 0, ease.out) : 0;
	const leave = exit ? tween(t, length - 0.16, length, 0, 1, ease.in) : 0;
	const shift = arrive * 260 - leave * 220;
	const speed = arrive + leave;
	return (
		<AbsoluteFill
			style={{
				transform: `translateX(${shift}px)`,
				opacity: 1 - 0.9 * Math.max(arrive, leave) ** 2,
				filter: speed > 0.01 ? `blur(${speed * 14}px)` : undefined,
			}}
		>
			{children}
		</AbsoluteFill>
	);
};

export const small: CSSProperties = {
	fontFamily: font,
	fontSize: 28,
	fontWeight: 600,
	letterSpacing: "0.01em",
	color: color.dim,
	fontFeatureSettings: '"tnum"',
};
