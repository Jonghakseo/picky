import type { FC } from "react";
import { ease, tween, type Keyframe, track } from "../lib/motion";

export type PointerKeyframe = Keyframe<{ x: number; y: number }>;

/**
 * The macOS arrow, drawn by the video because VM shots carry no pointer.
 * It sits in screen points inside the camera, so it scales with a zoom the way
 * a recorded pointer would. `clicks` are the seconds at which it presses.
 */
export const Pointer: FC<{ seconds: number; path: readonly PointerKeyframe[]; clicks?: readonly number[] }> = ({
	seconds,
	path,
	clicks = [],
}) => {
	const { x, y } = track(seconds, path);
	const first = path[0]?.at ?? 0;
	const opacity = tween(seconds, first, first + 0.2, 0, 1);
	let press = 1;
	for (const at of clicks) {
		if (seconds >= at - 0.06 && seconds < at + 0.22) {
			press = seconds < at ? tween(seconds, at - 0.06, at, 1, 0.84, ease.in) : tween(seconds, at, at + 0.22, 0.84, 1, ease.out);
		}
	}
	return (
		<>
			{clicks.map((at) => {
				const progress = tween(seconds, at, at + 0.5, 0, 1, ease.out);
				if (progress <= 0 || progress >= 1) return null;
				const size = 12 + progress * 52;
				return (
					<div
						key={at}
						style={{
							position: "absolute",
							left: x - size / 2,
							top: y - size / 2,
							width: size,
							height: size,
							borderRadius: "50%",
							border: "2px solid rgba(37,99,235,0.9)",
							background: "rgba(37,99,235,0.16)",
							opacity: 1 - progress,
						}}
					/>
				);
			})}
			<svg
				width={22}
				height={32}
				viewBox="0 0 22 32"
				style={{
					position: "absolute",
					left: x - 2,
					top: y - 1,
					opacity,
					transform: `scale(${press})`,
					transformOrigin: "2px 1px",
					filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.35))",
				}}
			>
				<path
					d="M2 1 L2 24.5 L7.6 19.4 L11.4 28.6 L15.2 27 L11.4 18 L19 18 Z"
					fill="#000"
					stroke="#fff"
					strokeWidth={1.6}
					strokeLinejoin="round"
				/>
			</svg>
		</>
	);
};
