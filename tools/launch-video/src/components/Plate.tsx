import type { CSSProperties, FC, ReactNode } from "react";
import { Img, staticFile } from "remotion";

export const plate = { width: 1920, height: 1080 } as const;

/** Where a camera looks on a plate, in screen points, and how far it is zoomed in. */
export type Camera = { x: number; y: number; zoom: number };

/**
 * A 4K shot of the desktop seen through a window of `width` x `height`.
 * Children are placed in the shot's own points, so anything pinned to the UI
 * (a pointer, a note) stays pinned while the camera moves.
 */
export const Plate: FC<{
	src: string;
	width?: number;
	height?: number;
	camera?: Camera;
	radius?: number;
	imageStyle?: CSSProperties;
	style?: CSSProperties;
	children?: ReactNode;
}> = ({
	src,
	width = plate.width,
	height = plate.height,
	camera = { x: plate.width / 2, y: plate.height / 2, zoom: width / plate.width },
	radius = 0,
	imageStyle,
	style,
	children,
}) => (
	<div style={{ position: "absolute", width, height, borderRadius: radius, overflow: "hidden", ...style }}>
		<div
			style={{
				position: "absolute",
				width: plate.width,
				height: plate.height,
				transformOrigin: "0 0",
				transform: `translate(${width / 2 - camera.x * camera.zoom}px, ${height / 2 - camera.y * camera.zoom}px) scale(${camera.zoom})`,
			}}
		>
			<Img
				src={staticFile(src)}
				style={{ position: "absolute", width: plate.width, height: plate.height, ...imageStyle }}
			/>
			{children}
		</div>
	</div>
);

/** The macOS arrow. Shots carry no pointer, so the film draws it. */
export const Arrow: FC<{ x: number; y: number; scale?: number }> = ({ x, y, scale = 1 }) => (
	<svg
		width={22 * scale}
		height={32 * scale}
		viewBox="0 0 22 32"
		style={{ position: "absolute", left: x - 2 * scale, top: y - 1 * scale, filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.35))" }}
	>
		<path
			d="M2 1 L2 24.5 L7.6 19.4 L11.4 28.6 L15.2 27 L11.4 18 L19 18 Z"
			fill="#000"
			stroke="#fff"
			strokeWidth={1.6}
			strokeLinejoin="round"
		/>
	</svg>
);
