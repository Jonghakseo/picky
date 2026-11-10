import type { FC, ReactNode } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { stage } from "../lib/brand";
import { tween, type Keyframe, track } from "../lib/motion";

/** Where the camera looks, in screen points, and how far it is zoomed in. */
export type CameraKeyframe = Keyframe<{ x: number; y: number; zoom: number }>;

/** A shot from the VM and the second it takes over the screen. */
export type ShotCue = { at: number; src: string };

/**
 * A stack of 4K shots of one desktop behind a camera. Below zoom 1 the desktop
 * is a rounded display floating on the backdrop; at 1 and above it fills the
 * frame. A later shot replaces the earlier one over `swap` seconds: fast enough
 * to read as the app changing state, slow enough not to pop.
 */
export const Screen: FC<{
	seconds: number;
	shots: readonly ShotCue[];
	camera: readonly CameraKeyframe[];
	swap?: number;
	children?: ReactNode;
}> = ({ seconds, shots, camera, swap = 0.12, children }) => {
	const { x, y, zoom } = track(seconds, camera);
	const left = stage.width / 2 - x * zoom;
	const top = stage.height / 2 - y * zoom;
	const framed = tween(zoom, 0.94, 1, 1, 0);
	return (
		<AbsoluteFill>
			<div
				style={{
					position: "absolute",
					width: stage.width,
					height: stage.height,
					transform: `translate(${left}px, ${top}px) scale(${zoom})`,
					transformOrigin: "0 0",
					borderRadius: 22 * framed,
					overflow: "hidden",
					boxShadow: `0 ${50 * framed}px ${140 * framed}px rgba(8,20,70,${0.5 * framed}), 0 0 0 ${1.5 * framed}px rgba(255,255,255,${0.28 * framed})`,
				}}
			>
				{shots.map((shot) =>
					seconds < shot.at ? null : (
						<Img
							key={shot.src}
							src={staticFile(shot.src)}
							style={{
								position: "absolute",
								width: stage.width,
								height: stage.height,
								opacity: tween(seconds, shot.at, shot.at + swap, 0, 1),
							}}
						/>
					),
				)}
				{children}
			</div>
		</AbsoluteFill>
	);
};
