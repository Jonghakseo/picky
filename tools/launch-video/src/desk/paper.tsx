import type { CSSProperties, ReactNode } from "react";
import { Img, staticFile } from "remotion";
import { CursorSpring } from "../../../../picky-day/src/desk/cursor-spring";
import { ease, tween } from "../lib/motion";

export const blue = "#2056ff";
export const ink = "#15161a";
export const mango = "#ff7048";
export const lemon = "#ffdf52";
export const paper = "#faf9f4";
export const round = "Nunito, Round, Pret";
export const shadow = "0 5px 8px #28233515, 0 25px 48px -16px #28233536, 0 1px 2px #28233533";
export const center: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center" };
export type Shot = { t: number; ko: boolean };
export const linear = (n: number) => Math.max(0, Math.min(1, n));
export const slide = (t: number, start: number, length = 0.5) => tween(t, start, start + length, 0, 1, ease.inOut);
// A firm stop like a sheet landing on a desk. The soft spring is only for Picky itself.
export function pop(t: number, start: number, length = 0.4) {
	const p = linear((t - start) / length);
	return 1 + (p - 1) ** 2 * (2.45 * (p - 1) + 1.45);
}

type PieceProps = {
	x: number;
	y: number;
	r?: number;
	s?: number;
	style?: CSSProperties;
	children: ReactNode;
};
export function Piece({ x, y, r = 0, s = 1, style, children }: PieceProps) {
	if (s <= 0) return null;
	return (
		<div
			style={{
				position: "absolute",
				left: x,
				top: y,
				width: "max-content",
				transform: `translate(-50%, -50%) rotate(${r}deg) scale(${s})`,
				...style,
			}}
		>
			{children}
		</div>
	);
}

export function Image({ file, w, style }: { file: string; w: number; style?: CSSProperties }) {
	return <Img src={staticFile(file)} style={{ width: w, display: "block", ...style }} />;
}

export function Paper({ color = paper }: { color?: string }) {
	const grid = color === blue ? "#ffffff13" : "#57709a15";
	return (
		<div
			style={{
				position: "absolute",
				inset: -100,
				backgroundColor: color,
				backgroundImage: `linear-gradient(${grid} 1.3px, transparent 1.3px),linear-gradient(90deg, ${grid} 1.3px, transparent 1.3px)`,
				backgroundSize: "62px 62px",
				backgroundPosition: "center",
			}}
		/>
	);
}

// Drawn in the same coordinate space as the pointer tip.
export function Pen({ points, color = blue, width = 12 }: { points: number[][]; color?: string; width?: number }) {
	return (
		<svg width="1920" height="1080" style={{ position: "absolute", overflow: "visible", left: 0, top: 0 }}>
			<polyline
				points={points.map((p) => p.join(",")).join(" ")}
				fill="none"
				stroke={color}
				strokeWidth={width}
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
export function Ring({
	t,
	start,
	cx,
	cy,
	rx,
	ry,
	color = blue,
	duration = 0.78,
	end,
	face = "happy",
}: {
	t: number;
	start: number;
	cx: number;
	cy: number;
	rx: number;
	ry: number;
	duration?: number;
	color?: string;
	end?: [number, number];
	face?: string;
}) {
	const point = (u: number) => {
		const a = (0.6 - 2.13 * u) * Math.PI;
		const dx = Math.cos(a) * rx;
		return [cx + dx + 7 * Math.sin(3 * a), cy + Math.sin(a) * ry - dx * 0.12 + 17 * (u - 0.5)];
	};
	const path = (v: number) => {
		const u = linear((v - start) / duration);
		const [x, y] = point(u) as [number, number];
		const enter = slide(v, start - 0.45, 0.45);
		const exit = end ? slide(v, start + duration, 0.45) : 0;
		return [x + 660 * (1 - enter) + ((end?.[0] ?? x) - x) * exit, y + 480 * (1 - enter) + ((end?.[1] ?? y) - y) * exit];
	};
	const progress = linear((t - start) / duration);
	return (
		<>
			<Pen
				points={Array.from({ length: Math.ceil(progress * 150) + 1 }, (_, i) => point(Math.min(i / 150, progress)))}
				color={color}
			/>
			<Pointer t={t} at={path} face={progress === 1 ? face : "normal"} />
		</>
	);
}

export function Pointer({
	t,
	at,
	face = "normal",
	size = 1,
}: {
	t: number;
	at: (time: number) => number[];
	face?: string;
	size?: number;
}) {
	// Render frames can be requested in any order. Recreate the last second of the Mac's 60 Hz clock.
	const [x, y] = at(t) as [number, number];
	const from = at(t - 1);
	const cursor = new CursorSpring(from[0]!, from[1]!, 0);
	for (let i = 1; i <= 60; i++) {
		const p = at(t - 1 + i / 60);
		cursor.step(p[0]!, p[1]!, (i * 1000) / 60);
	}
	return (
		<>
			<Piece x={x + 19 * size} y={y + 25 * size} s={size}>
				<Image file="mac-arrow.svg" w={49} />
			</Piece>
			<Piece
				x={cursor.x + 85 * size}
				y={cursor.y + 47 * size}
				s={size}
				style={{ filter: "drop-shadow(0 1px 2px white) drop-shadow(0 2px 3px #112a6430)" }}
			>
				<Image file={`picky-cursor-${face}.svg`} w={83} />
			</Piece>
		</>
	);
}

export function Rays({ x, y, t, color = mango }: { x: number; y: number; t: number; color?: string }) {
	return (
		<Piece x={x} y={y} s={pop(t, 0)}>
			<svg width="94" height="88" viewBox="0 0 80 72">
				<path
					stroke={color}
					strokeWidth="6"
					strokeLinecap="round"
					d="M9 35Q11 26 18 7M29 45Q47 25 58 17M43 63Q58 56 72 55"
					fill="none"
				/>
			</svg>
		</Piece>
	);
}
export function Voice({ t, ko, input = false }: Shot & { input?: boolean }) {
	return (
		<div
			style={{
				...center,
				background: ink,
				color: "white",
				borderRadius: 80,
				padding: "16px 29px",
				fontSize: 31,
				fontWeight: 650,
				gap: 18,
				letterSpacing: "-0.02em",
			}}
		>
			{input ? (
				ko ? (
					"빠른 입력"
				) : (
					"Quick Input"
				)
			) : (
				<div style={{ ...center, height: 38, gap: 5 }}>
					{Array.from({ length: 8 }, (_, i) => (
						<span
							key={i}
							style={{
								width: 6,
								height: 7 + 29 * Math.abs(Math.sin(i * 0.72 + t * 12) * Math.cos(i * 0.46 - t * 7)),
								borderRadius: 6,
								background: lemon,
							}}
						/>
					))}
				</div>
			)}
			{!input && (ko ? "눌러서 말하기" : "Push to Talk")}
			<span style={{ fontFamily: round, color: "#f8de72", fontWeight: 800 }}>{input ? "⌃ × 2" : "⌃ + ⌥"}</span>
		</div>
	);
}

// Echo the landing page high-five with a little shower of paper offcuts.
export function HighFive({ t, x, y }: { t: number; x: number; y: number }) {
	if (t < 0 || t > 0.83) return null;
	return (
		<>
			{Array.from({ length: 16 }, (_, i) => {
				const a = (i * Math.PI) / 8;
				const u = linear((t - (i % 3) * 0.033) / 0.73);
				const r = (1 - (1 - u) ** 3) * (125 + (i % 4) * 36);
				return (
					<Piece
						key={i}
						x={x + r * Math.cos(a)}
						y={y + r * Math.sin(a) + 80 * u * u}
						r={i * 55 + 230 * u}
						s={Math.sin(Math.PI * u)}
						style={{
							width: i % 2 ? 28 : 16,
							height: 15,
							borderRadius: i % 2 ? 2 : 16,
							background: [blue, lemon, mango, "#36bfab"][i % 4],
						}}
					>
						{null}
					</Piece>
				);
			})}
		</>
	);
}

export function Tape() {
	return (
		<Piece
			x={0}
			y={0}
			r={-6}
			style={{
				background: "#ebd497b5",
				width: 322,
				height: 79,
				clipPath: "polygon(2% 0,100% 0,99% 16%,100% 33%,98.7% 46%,100% 75%,99% 100%,0 100%,1% 78%,0 57%,2% 33%,0 19%)",
			}}
		>
			{null}
		</Piece>
	);
}
export function Photo({ city = "fuji", tape = true }: { city?: string; tape?: boolean }) {
	return (
		<div style={{ width: 802, padding: "32px 32px 22px", background: "white", boxShadow: shadow, position: "relative" }}>
			<Image file={`${city}.webp`} w={738} style={{ height: 578, objectFit: "cover" }} />
			<div
				style={{ ...center, height: 104, gap: 20, fontFamily: round, fontSize: 50, fontWeight: 900, letterSpacing: "-0.055em" }}
			>
				Japan, in spring{" "}
				<svg width="53" height="53" viewBox="0 0 52 52">
					<path d="M27 43C-18 18 11 -2 25 19C35 -8 65 12 27 43Z" fill="none" stroke={mango} strokeWidth="6" />
				</svg>
			</div>
			{tape && (
				<Piece x={400} y={-2}>
					<Tape />
				</Piece>
			)}
		</div>
	);
}
export function Ticket() {
	return (
		<div style={{ background: "white", boxShadow: shadow, borderRadius: 26, overflow: "hidden", width: 800, fontWeight: 800 }}>
			<div
				style={{
					...center,
					justifyContent: "space-between",
					padding: "15px 34px",
					background: blue,
					color: "white",
					fontFamily: round,
					fontSize: 37,
				}}
			>
				Pacific Air <span style={{ fontSize: 22, letterSpacing: 4 }}>BOARDING PASS</span>
			</div>
			<div style={{ ...center, justifyContent: "space-between", padding: "22px 36px" }}>
				<div>
					<div style={{ ...center, fontSize: 105, letterSpacing: "-.05em", gap: 48, fontWeight: 950 }}>
						ICN{" "}
						<svg width="76" height="76" viewBox="0 0 24 24">
							<path
								transform="rotate(90,12,12)"
								fill={blue}
								d="m2 15 8-6 1-7q1-2 2 0l1 7 8 6v2l-8-3-.6 5 3 2v1.5L12 21 7.6 22.5V21l3-2-.6-5-8 3Z"
							/>
						</svg>{" "}
						HND
					</div>
					<div style={{ font: "bold 30px monospace", margin: "15px 0 11px" }}>12 APR　 PA 208　 08:20　 18A</div>
				</div>
				<div
					style={{
						width: 112,
						height: 178,
						background: `repeating-linear-gradient(0deg,${ink} 0 5px,transparent 5px 8px,${ink} 8px 10px,transparent 10px 14px,${ink} 14px 22px,transparent 22px 29px)`,
					}}
				/>
			</div>
		</div>
	);
}
