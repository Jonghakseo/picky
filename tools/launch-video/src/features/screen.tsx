import type { CSSProperties, FC, ReactNode } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { color, frame } from "../lib/design";
import { ease, track, tween, type Keyframe } from "../lib/motion";

/**
 * Where the camera looks. (x, y) is a point of the desktop in its 1920x1080 points, held
 * at (ax, ay) in the frame. `tilt` 1 turns the screen away like a display seen from the
 * left, as in the launch film's ScreenView. Unlike ScreenView, the frame point moves too,
 * so a card in the screen's corner can be framed without showing the desktop's edge.
 */
export type Cam = { x: number; y: number; zoom: number; tilt: number; ax: number; ay: number };
export const cam = (x: number, y: number, zoom: number, tilt = 0, ax = 1180, ay = 470): Cam => ({ x, y, zoom, tilt, ax, ay });

export type Shot = { at: number; src: string };

/**
 * The desktop behind the camera. `shots` are names under public/shots/<lang>/features/<film>/;
 * a later shot replaces the one before it on its frame.
 * Without shots the screen is an empty panel: the place a film's real screens will go.
 * `push` keeps the camera moving through a hold.
 */
export const Screen: FC<{
	t: number;
	camera: readonly Keyframe<Cam>[];
	shots?: readonly Shot[];
	folder?: string;
	push?: number;
	dim?: number;
	children?: ReactNode;
}> = ({ t, camera, shots, folder = "", push = 0.004, dim = 0, children }) => {
	const view = track(t, camera);
	const zoom = view.zoom * (1 + push * t);
	let current = 0;
	shots?.forEach((shot, index) => {
		if (t >= shot.at) current = index;
	});
	// A new shot replaces the last one on its frame, as a real screen updates. The launch film's
	// tenth-of-a-second blend showed two different pages at once when the page changed.
	const visible = shots ? shots.slice(current, current + 1) : [];
	return (
		<AbsoluteFill style={{ perspective: 2600, perspectiveOrigin: `${view.ax}px ${view.ay}px` }}>
			<div
				style={{
					position: "absolute",
					width: frame.width,
					height: frame.height,
					transformOrigin: `${view.x}px ${view.y}px`,
					transform: `translate(${view.ax - view.x}px, ${view.ay - view.y}px) rotateY(${-15 * view.tilt}deg) rotateX(${4 * view.tilt}deg) scale(${zoom})`,
					borderRadius: 18,
					overflow: "hidden",
					background: shots ? undefined : "linear-gradient(160deg, #121829 0%, #0A0E1A 60%, #080B15 100%)",
					boxShadow:
						"0 0 0 1px rgba(244,246,255,0.14), 0 70px 180px rgba(37,99,235,0.38), 0 30px 80px rgba(0,0,0,0.55)",
				}}
			>
				{visible.map((shot) => (
					<Img
						key={shot.src}
						src={staticFile(`shots/${folder}/${shot.src}.png`)}
						style={{
							position: "absolute",
							width: frame.width,
							height: frame.height,
						}}
					/>
				))}
				{children}
				{dim > 0 ? <AbsoluteFill style={{ background: color.ink, opacity: dim }} /> : null}
			</div>
		</AbsoluteFill>
	);
};

/**
 * A soft pool of light on one thing of the screen (the Vault notice): everything else is
 * pressed dark while the camera holds it. Desktop points, so it rides with the camera.
 * Nothing is drawn on the thing itself; the hole's edge is blurred so it reads as light,
 * not as a cut-out.
 */
export type Spot = { from: number; to: number; x: number; y: number; w: number; h: number; radius?: number };

/** How much of a spot's light is on at `t`, 0 to 1. */
const lit = (t: number, spot: Spot) =>
	tween(t, spot.from, spot.from + 0.45, 0, 1, ease.out) * (1 - tween(t, spot.to - 0.35, spot.to, 0, 1, ease.in));

export const Spotlight: FC<{ t: number; spots: readonly Spot[]; depth?: number; soft?: number }> = ({
	t,
	spots,
	depth = 0.7,
	soft = 18,
}) => {
	const pools = spots.map((spot) => ({ spot, amount: lit(t, spot) })).filter((pool) => pool.amount > 0);
	if (pools.length > 1) return <Pools pools={pools} depth={depth} soft={soft} />;
	return (
		<>
			{spots.map((spot, index) => {
				const amount = lit(t, spot);
				if (amount <= 0) return null;
				const pad = soft * 0.45;
				return (
					<div key={index} style={{ position: "absolute", inset: 0, filter: `blur(${soft}px)`, pointerEvents: "none" }}>
						<div
							style={{
								position: "absolute",
								left: spot.x - spot.w / 2 - pad,
								top: spot.y - spot.h / 2 - pad,
								width: spot.w + pad * 2,
								height: spot.h + pad * 2,
								borderRadius: (spot.radius ?? 16) + pad,
								boxShadow: `0 0 0 4000px rgba(5,7,14,${depth * amount})`,
							}}
						/>
					</div>
				);
			})}
		</>
	);
};

/**
 * Two or more things lit at once (C's handed item and the Pickle that took it): one darkness with
 * a hole for each. Two of the single lights above would each darken the other's pool. A pool whose
 * light is lower than the brightest one's is filled back in by the difference.
 */
const Pools: FC<{ pools: readonly { spot: Spot; amount: number }[]; depth: number; soft: number }> = ({ pools, depth, soft }) => {
	const most = Math.max(...pools.map((pool) => pool.amount));
	const pad = soft * 0.45;
	const hole = ({ x, y, w, h, radius = 16 }: Spot) => {
		const r = Math.min(radius + pad, w / 2 + pad, h / 2 + pad);
		const left = x - w / 2 - pad;
		const top = y - h / 2 - pad;
		const right = x + w / 2 + pad;
		const bottom = y + h / 2 + pad;
		return `M${left + r} ${top}H${right - r}A${r} ${r} 0 0 1 ${right} ${top + r}V${bottom - r}A${r} ${r} 0 0 1 ${right - r} ${bottom}H${left + r}A${r} ${r} 0 0 1 ${left} ${bottom - r}V${top + r}A${r} ${r} 0 0 1 ${left + r} ${top}Z`;
	};
	// The screen clips what is drawn on it, so the darkness only has to reach past its edges by more than the blur.
	const far = soft * 8;
	const around = `M${-far} ${-far}H${frame.width + far}V${frame.height + far}H${-far}Z`;
	return (
		<div style={{ position: "absolute", inset: 0, filter: `blur(${soft}px)`, pointerEvents: "none" }}>
			<svg width={frame.width} height={frame.height} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
				<path fillRule="evenodd" fill={`rgba(5,7,14,${depth * most})`} d={`${around}${pools.map((pool) => hole(pool.spot)).join("")}`} />
				{pools.map((pool, index) =>
					pool.amount < most ? <path key={index} fill={`rgba(5,7,14,${depth * (most - pool.amount)})`} d={hole(pool.spot)} /> : null,
				)}
			</svg>
		</div>
	);
};

/**
 * The user's own pointer, which a screenshot never holds. Drawn as the macOS arrow with its
 * tip at (x, y) in desktop points, inside a Screen so it stays on the desktop.
 */
export const Pointer: FC<{ x: number; y: number; size?: number; style?: CSSProperties }> = ({ x, y, size = 20, style }) => (
	<svg
		width={size}
		height={size * 1.5}
		viewBox="0 0 20 30"
		style={{ position: "absolute", left: x - size * 0.05, top: y - size * 0.05, overflow: "visible", ...style }}
	>
		<path
			d="M1 1 L1 23 L6.4 18 L10 26.6 L13.6 25.1 L10.1 16.8 L17.4 16.8 Z"
			fill="#000"
			stroke="#fff"
			strokeWidth={1.6}
			strokeLinejoin="round"
			style={{ filter: "drop-shadow(0 1.5px 2px rgba(0,0,0,0.45))" }}
		/>
	</svg>
);
