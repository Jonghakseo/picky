import type { CSSProperties, FC } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { color, font } from "../lib/design";
import { ease, track, tween, type Keyframe } from "../lib/motion";
import { Screen, type Cam } from "./screen";
import type { SceneProps } from "./spec-kit";

// What film B draws itself (docs/feature-films.md section 9): the phone's frame, its lock screen
// and notification, the touch marks, and the coffee. The phone's screens are the real phone web
// app with sample data (public/shots/<lang>/features/b/phone-*.png, 402x778 CSS px at 3x).
// Every place and time comes from film-b.ts; nothing here knows a shot's coordinates.

/** The phone's screen in points: the status bar, the web app's 778, the home indicator. */
const SCREEN = { width: 402, height: 874, status: 62, web: 778, home: 34 };
const BEZEL = 14;
/** The web app's own background, under its status bar and home indicator. */
const APP_BG = "#171918";

/** Where the phone stands: the screen point (px, py) is held at frame point (ax, ay), scaled by `zoom`. `turn` 1 turns it a little away. */
export type PhonePose = { px: number; py: number; ax: number; ay: number; zoom: number; turn: number };

/** A screen of the web app from `at` on; `tap` is where a finger pressed to get there, in the web app's CSS px. */
export type PhoneScreen = { at: number; src: string; tap?: { x: number; y: number } };

export type PhonePlan = {
	/** The desk left behind: a shot, the camera that backs away from it, how dark it gets. */
	desk: { shot: string; camera: readonly Keyframe<Cam>[]; dimFrom: number; dimTo: number; dim: number };
	/** The phone comes up from below over these seconds. */
	rise: readonly [number, number];
	pose: readonly Keyframe<PhonePose>[];
	clock: string;
	date: string;
	/** The notification's words are the product's (agentd/src/gateway/push/push-copy.ts). */
	notification: { at: number; app: string; when: string; title: string; body: string; y: number };
	/** The notification is pressed: the room slides up over the lock screen. */
	open: { at: number; tap: { x: number; y: number } };
	screens: readonly PhoneScreen[];
};

/** A finger's touch: a pale disc pressed in and let go. Screen points. */
const Touch: FC<{ t: number; at: number; x: number; y: number }> = ({ t, at, x, y }) => {
	// Pressed just before the screen answers it, let go just after: most of it is seen on the screen it pressed.
	const down = tween(t, at - 0.16, at - 0.04, 0, 1, ease.out);
	const up = tween(t, at + 0.02, at + 0.26, 0, 1, ease.in);
	const amount = down * (1 - up);
	if (amount <= 0) return null;
	const size = 46;
	return (
		<div
			style={{
				position: "absolute",
				left: x - size / 2,
				top: y - size / 2,
				width: size,
				height: size,
				borderRadius: "50%",
				background: "rgba(255,255,255,0.42)",
				boxShadow: "0 0 0 1.5px rgba(255,255,255,0.35)",
				opacity: amount,
				transform: `scale(${1.15 - 0.15 * down + 0.1 * up})`,
			}}
		/>
	);
};

const Battery: FC<{ tone?: string }> = ({ tone = "rgba(244,246,255,0.75)" }) => (
	<span style={{ width: 27, height: 13, borderRadius: 4, border: `1.5px solid ${tone}`, boxSizing: "border-box" }} />
);

/** The status bar the launch film's phone drew: the time on the left (not on the lock screen), the island, a battery's outline. */
const StatusBar: FC<{ clock?: string; background?: string }> = ({ clock, background }) => (
	<div
		style={{
			height: SCREEN.status,
			background,
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			padding: "8px 34px 0",
			boxSizing: "border-box",
			fontFamily: font,
			fontSize: 17,
			fontWeight: 600,
			color: color.white,
		}}
	>
		<span style={{ width: 40 }}>{clock ?? ""}</span>
		<span style={{ width: 100, height: 30, borderRadius: 15, background: "#000" }} />
		<span style={{ width: 40, display: "flex", justifyContent: "flex-end" }}>
			<Battery />
		</span>
	</div>
);

const LockScreen: FC<{ t: number; plan: PhonePlan }> = ({ t, plan }) => {
	const note = plan.notification;
	const arrive = tween(t, note.at, note.at + 0.45, 0, 1, ease.out);
	const text: CSSProperties = { fontFamily: font, color: color.white, letterSpacing: "-0.01em" };
	return (
		<div
			style={{
				position: "absolute",
				inset: 0,
				background: "linear-gradient(180deg, #141B31 0%, #0B0F1D 55%, #080A12 100%)",
			}}
		>
			<StatusBar />
			<div style={{ ...text, textAlign: "center", fontSize: 21, fontWeight: 600, opacity: 0.86, marginTop: 34 }}>{plan.date}</div>
			<div style={{ ...text, textAlign: "center", fontSize: 104, fontWeight: 700, lineHeight: 1, marginTop: 6, letterSpacing: "-0.03em" }}>
				{plan.clock}
			</div>
			{arrive > 0 ? (
				<div
					style={{
						position: "absolute",
						left: 12,
						right: 12,
						top: note.y,
						padding: "14px 16px 15px 14px",
						borderRadius: 24,
						background: "rgba(58,64,82,0.72)",
						boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
						display: "flex",
						gap: 12,
						alignItems: "flex-start",
						opacity: arrive,
						transform: `translateY(${(1 - arrive) * -34}px)`,
					}}
				>
					<Img
						src={staticFile("shots/art/picky-icon-192.png")}
						style={{ width: 40, height: 40, borderRadius: 10, flexShrink: 0, marginTop: 2 }}
					/>
					<div style={{ flex: 1, minWidth: 0 }}>
						<div style={{ ...text, display: "flex", justifyContent: "space-between", fontSize: 14, fontWeight: 600, opacity: 0.62 }}>
							<span>{note.app}</span>
							<span>{note.when}</span>
						</div>
						<div style={{ ...text, fontSize: 17, fontWeight: 700, marginTop: 3 }}>{note.title}</div>
						<div style={{ ...text, fontSize: 16, fontWeight: 500, marginTop: 2, opacity: 0.9 }}>{note.body}</div>
					</div>
				</div>
			) : null}
			<div style={{ position: "absolute", left: 0, right: 0, bottom: 10, display: "flex", justifyContent: "center" }}>
				<span style={{ width: 138, height: 5, borderRadius: 3, background: "rgba(244,246,255,0.8)" }} />
			</div>
		</div>
	);
};

/** The phone web app's room: whichever screen is current, replaced on its frame. */
const Room: FC<{ t: number; plan: PhonePlan; folder: string }> = ({ t, plan, folder }) => {
	let current = plan.screens[0];
	for (const screen of plan.screens) if (t >= screen.at) current = screen;
	return (
		<div style={{ position: "absolute", inset: 0, background: APP_BG }}>
			<StatusBar clock={plan.clock} background={APP_BG} />
			{current ? (
				<Img
					src={staticFile(`shots/${folder}/${current.src}.png`)}
					style={{ display: "block", width: SCREEN.width, height: SCREEN.web }}
				/>
			) : null}
			<div style={{ height: SCREEN.home, display: "flex", alignItems: "center", justifyContent: "center" }}>
				<span style={{ width: 138, height: 5, borderRadius: 3, background: "rgba(244,246,255,0.8)" }} />
			</div>
		</div>
	);
};

/**
 * Bars 15 to 18 of B: the desk backs away into the dark and the phone comes up in front of it,
 * locked; the notification comes down, is pressed, and the question is answered in the room.
 */
export const phoneScene = (plan: PhonePlan): FC<SceneProps> => {
	const PhoneScene: FC<SceneProps> = ({ t, lang }) => {
		const folder = `${lang}/features/b`;
		const deskDim = tween(t, plan.desk.dimFrom, plan.desk.dimTo, 0, plan.desk.dim, ease.inOut);
		const deskBlur = tween(t, plan.desk.dimFrom, plan.desk.dimTo, 0, 5, ease.inOut);
		const rise = tween(t, plan.rise[0], plan.rise[1], 0, 1, ease.out);
		const pose = track(t, plan.pose);
		const slide = tween(t, plan.open.at, plan.open.at + 0.2, 0, 1, ease.out);
		const touches = plan.screens.flatMap((screen) => (screen.tap ? [{ at: screen.at, ...screen.tap }] : []));
		const ox = pose.px + BEZEL;
		const oy = pose.py + BEZEL;
		return (
			<AbsoluteFill>
				<AbsoluteFill style={{ filter: deskBlur > 0.05 ? `blur(${deskBlur}px)` : undefined }}>
					<Screen t={t} camera={plan.desk.camera} shots={[{ at: 0, src: plan.desk.shot }]} folder={folder} dim={deskDim} />
				</AbsoluteFill>
				{/* The light the phone's screen throws on the dark around it. */}
				<AbsoluteFill
					style={{
						opacity: rise,
						background: `radial-gradient(700px 620px at ${pose.ax}px ${pose.ay}px, rgba(37,99,235,0.22), rgba(37,99,235,0) 70%)`,
					}}
				/>
				<AbsoluteFill style={{ perspective: 2400, perspectiveOrigin: `${pose.ax}px ${pose.ay}px` }}>
					<div
						style={{
							position: "absolute",
							left: 0,
							top: 0,
							width: SCREEN.width + BEZEL * 2,
							height: SCREEN.height + BEZEL * 2,
							boxSizing: "border-box",
							padding: BEZEL,
							borderRadius: 68,
							background: "#0B0D14",
							border: "2px solid rgba(244,246,255,0.22)",
							boxShadow: "0 70px 180px rgba(37,99,235,0.42), 0 34px 90px rgba(0,0,0,0.65)",
							transformOrigin: `${ox}px ${oy}px`,
							transform: `translate(${pose.ax - ox}px, ${pose.ay - oy + (1 - rise) * 980}px) rotateY(${-9 * pose.turn}deg) rotateZ(${-2.2 * pose.turn}deg) scale(${pose.zoom})`,
						}}
					>
						<div
							style={{
								position: "relative",
								width: SCREEN.width,
								height: SCREEN.height,
								borderRadius: 54,
								overflow: "hidden",
								background: "#080A12",
							}}
						>
							<LockScreen t={t} plan={plan} />
							{/* The notification's press is on the lock screen; the room slides up over it. */}
							<Touch t={t} at={plan.open.at} x={plan.open.tap.x} y={plan.open.tap.y} />
							{slide > 0 ? (
								<div style={{ position: "absolute", inset: 0, transform: `translateY(${(1 - slide) * SCREEN.height}px)` }}>
									<Room t={t} plan={plan} folder={folder} />
								</div>
							) : null}
							{touches.map((touch) => (
								<Touch key={touch.at} t={t} at={touch.at} x={touch.x} y={touch.y + SCREEN.status} />
							))}
						</div>
					</div>
				</AbsoluteFill>
			</AbsoluteFill>
		);
	};
	return PhoneScene;
};

/** Where the cup stands in the frame, when it is set down, and where the desk meets the screen. */
export type CoffeePlan = { land: number; x: number; bottom: number; height: number; desk: number; dimFrom: number; dimTo: number };

/**
 * A paper cup with a lid and a sleeve, set down in front of the screen: flat planes lit from
 * behind by the screen, so its face is in shade and its edges carry the screen's blue; its
 * shadow falls toward us on the desk. No logo, no steam.
 */
export const coffee = (plan: CoffeePlan): FC<SceneProps> => {
	const Coffee: FC<SceneProps> = ({ t }) => {
		// The room goes a little darker before the cup comes, so the cup is the thing in front.
		const room = tween(t, plan.dimFrom, plan.dimTo, 0, 1, ease.inOut);
		const down = tween(t, plan.land, plan.land + 0.26, 0, 1, ease.out);
		const settle = Math.max(0, t - plan.land);
		const scale = (plan.height / 560) * (1 + 0.006 * settle);
		const width = 300 * scale;
		const height = 560 * scale;
		const here = t >= plan.land - 0.02;
		return (
			<AbsoluteFill style={{ pointerEvents: "none" }}>
				<AbsoluteFill style={{ background: "rgba(5,7,14,0.5)", opacity: room }} />
				{/* The desk in front of the screen: dark, with the screen's light spilled on it. */}
				<div
					style={{
						position: "absolute",
						left: 0,
						right: 0,
						top: plan.desk,
						bottom: 0,
						opacity: room,
						background: [
							"radial-gradient(1100px 240px at 50% 0%, rgba(70,120,255,0.18), rgba(70,120,255,0) 70%)",
							// Where the cup stands, the desk catches more of the screen's light, so its shadow reads.
							`radial-gradient(${plan.height * 0.75}px ${plan.height * 0.2}px at ${plan.x}px ${plan.bottom - plan.desk}px, rgba(90,130,255,0.26), rgba(90,130,255,0) 75%)`,
							"linear-gradient(180deg, rgba(5,7,14,0.55) 0%, rgba(5,7,14,0.92) 100%)",
						].join(","),
					}}
				/>
				{here ? (
					<>
						{/* Lit from behind, the cup's shadow falls toward us. */}
						<div
							style={{
								position: "absolute",
								left: plan.x - width * 0.5,
								top: plan.bottom - height * 0.03,
								width: width,
								height: height * 0.09,
								borderRadius: "50%",
								background: "rgba(0,0,0,0.85)",
								filter: `blur(${14 * scale}px)`,
								opacity: down,
								transform: `scale(${0.8 + 0.2 * down})`,
							}}
						/>
						<svg
							width={width}
							height={height}
							viewBox="0 0 300 560"
							style={{
								position: "absolute",
								left: plan.x - width / 2,
								top: plan.bottom - height,
								overflow: "visible",
								opacity: tween(t, plan.land, plan.land + 0.06, 0, 1),
								transform: `translateY(${(1 - down) * -120}px)`,
							}}
						>
							<defs>
								{/* Across each surface: the screen's blue on both edges, shade on the face. */}
								<linearGradient id="b-cup" x1="0" x2="1" y1="0" y2="0">
									<stop offset="0" stopColor="#B7CBFF" />
									<stop offset="0.07" stopColor="#8D93A6" />
									<stop offset="0.45" stopColor="#74767F" />
									<stop offset="0.9" stopColor="#55565E" />
									<stop offset="1" stopColor="#8EA6E6" />
								</linearGradient>
								<linearGradient id="b-sleeve" x1="0" x2="1" y1="0" y2="0">
									<stop offset="0" stopColor="#A496B8" />
									<stop offset="0.07" stopColor="#7A5A3E" />
									<stop offset="0.45" stopColor="#694B32" />
									<stop offset="0.9" stopColor="#4B3524" />
									<stop offset="1" stopColor="#7E7AA6" />
								</linearGradient>
								<linearGradient id="b-lid" x1="0" x2="1" y1="0" y2="0">
									<stop offset="0" stopColor="#C4D4FF" />
									<stop offset="0.07" stopColor="#9EA4B6" />
									<stop offset="0.45" stopColor="#868893" />
									<stop offset="0.9" stopColor="#62636C" />
									<stop offset="1" stopColor="#9CB2EE" />
								</linearGradient>
							</defs>
							{/* The cup, wider at the top. */}
							<path d="M28 86 L272 86 L240 540 Q239 552 226 552 L74 552 Q61 552 60 540 Z" fill="url(#b-cup)" />
							{/* The sleeve. */}
							<path d="M18.5 222 L281.5 222 L267 420 L33 420 Z" fill="url(#b-sleeve)" />
							<path d="M18.5 222 L281.5 222 L281 227 L19 227 Z" fill="rgba(0,0,0,0.18)" />
							{/* The lid: a rim, and the raised top over it, whose upper edge catches the light. */}
							<path d="M14 66 Q14 58 22 58 L278 58 Q286 58 286 66 L286 88 Q286 96 278 96 L22 96 Q14 96 14 88 Z" fill="url(#b-lid)" />
							<path d="M16 92 L284 92 L284 96 L16 96 Z" fill="rgba(0,0,0,0.22)" />
							<path d="M38 58 L52 20 Q55 12 64 12 L236 12 Q245 12 248 20 L262 58 Z" fill="url(#b-lid)" />
							<path d="M56 14 Q58 12 64 12 L236 12 Q242 12 244 14 Z" fill="#D8E3FF" opacity={0.6} />
							<path d="M16 60 Q18 58 22 58 L278 58 Q282 58 284 60 Z" fill="#D8E3FF" opacity={0.3} />
						</svg>
					</>
				) : null}
			</AbsoluteFill>
		);
	};
	return Coffee;
};
