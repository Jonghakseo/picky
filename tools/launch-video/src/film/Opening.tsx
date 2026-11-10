import type { FC } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { Mascot } from "../components/Mascot";
import { Grain, Stage } from "../components/Stage";
import { Display, Keycap, Keys } from "../components/Type";
import { color, font, frame, type Lang } from "../lib/design";
import { ease, tween } from "../lib/motion";
import { copy } from "./copy";
import { Rise, small, spoken, useSeconds } from "./kit";

// The cold open: the three chores of showing an AI your screen, then the cut that removes them.
export const openingLength = 8;
export const turnLength = 2;

const cut = { capture: 0, paste: 2.5, explain: 4.5, erase: 6.5 };
// What the screenshot grabs, in desktop points of the ask-idle shot.
const grab = { left: 250, top: 150, width: 1290, height: 560 };

const Desk: FC<{ lang: Lang; style?: React.CSSProperties }> = ({ lang, style }) => (
	<Img
		src={staticFile(`shots/${lang}/ask-idle.png`)}
		style={{ position: "absolute", width: frame.width, height: frame.height, ...style }}
	/>
);

const Capture: FC<{ t: number; lang: Lang }> = ({ t, lang }) => {
	const drag = tween(t, 0.45, 1.75, 0, 1, ease.inOut);
	const width = Math.max(2, grab.width * drag);
	const height = Math.max(2, grab.height * drag);
	const flash = t < 2 ? tween(t, 1.95, 2, 0, 0.9) : tween(t, 2, 2.35, 0.9, 0, ease.out);
	const lift = tween(t, 2, 2.5, 0, 1, ease.out);
	return (
		<AbsoluteFill style={{ backgroundColor: color.ink }}>
			<AbsoluteFill style={{ transform: `scale(${1.05 - 0.02 * t})` }}>
				<Desk lang={lang} style={{ filter: "saturate(0.12) brightness(0.32)" }} />
				<div
					style={{
						position: "absolute",
						left: grab.left,
						top: grab.top,
						width,
						height,
						overflow: "hidden",
						opacity: drag > 0 ? 1 : 0,
						transform: `scale(${1 + 0.025 * lift})`,
						boxShadow: `0 0 0 1.5px rgba(255,255,255,0.95), 0 ${30 + 40 * lift}px ${90 + 60 * lift}px rgba(0,0,0,0.65)`,
					}}
				>
					<Desk lang={lang} style={{ left: -grab.left, top: -grab.top }} />
					<AbsoluteFill style={{ background: "#fff", opacity: flash }} />
				</div>
				{t < 2 && drag > 0 ? (
					<>
						<svg
							width={56}
							height={56}
							viewBox="0 0 56 56"
							style={{ position: "absolute", left: grab.left + width - 28, top: grab.top + height - 28 }}
						>
							<g stroke="#fff" strokeWidth={2} strokeLinecap="round">
								<line x1={28} y1={2} x2={28} y2={20} />
								<line x1={28} y1={36} x2={28} y2={54} />
								<line x1={2} y1={28} x2={20} y2={28} />
								<line x1={36} y1={28} x2={54} y2={28} />
								<circle cx={28} cy={28} r={7} fill="none" />
							</g>
						</svg>
						<div
							style={{
								...small,
								position: "absolute",
								left: grab.left + width + 22,
								top: grab.top + height + 22,
								padding: "6px 10px",
								borderRadius: 8,
								background: "rgba(5,7,14,0.82)",
								fontSize: 20,
								color: color.white,
							}}
						>
							{Math.round(width)} × {Math.round(height)}
						</div>
					</>
				) : null}
			</AbsoluteFill>
			<AbsoluteFill style={{ background: "linear-gradient(to top, rgba(5,7,14,0.95) 6%, rgba(5,7,14,0) 44%)" }} />
			<div style={{ position: "absolute", left: frame.margin, bottom: 84 }}>
				<Rise t={t} at={0.1} out={2.25}>
					<div style={{ ...small, display: "flex", alignItems: "center", gap: 18 }}>
						<span style={{ color: color.white }}>01</span>
						<span style={{ width: 44, height: 2, background: color.line }} />
						<Keys>
							{["⌘", "⇧", "4"].map((cap) => (
								<Keycap key={cap} held={t >= 0.3 && t < 1.95} tone={color.white}>
									{cap}
								</Keycap>
							))}
						</Keys>
					</div>
				</Rise>
				<Rise t={t} at={0.18} out={2.25} style={{ marginTop: 20 }}>
					<Display size={lang === "ko" ? 156 : 170}>{copy.capture[lang]}</Display>
				</Rise>
			</div>
			<Grain />
		</AbsoluteFill>
	);
};

/** The unnamed chat box the screenshot is pasted into. It is no particular service. */
const ChatBox: FC<{ t: number; lang: Lang }> = ({ t, lang }) => {
	const arrive = tween(t, cut.paste, cut.paste + 0.4, 0, 1, ease.out);
	const drop = tween(t, cut.paste + 0.35, cut.paste + 0.62, 0, 1, ease.out);
	const typed = spoken(copy.typed[lang], t, cut.explain + 0.15, cut.erase - 0.1);
	const caret = t > cut.explain && Math.floor(t * 2.5) % 2 === 0;
	const thumb = { width: 320, height: Math.round((320 * grab.height) / grab.width) };
	const scale = thumb.width / grab.width;
	return (
		<div
			style={{
				position: "absolute",
				left: 800,
				top: 250,
				width: 1000,
				minHeight: 520,
				boxSizing: "border-box",
				borderRadius: 34,
				padding: 34,
				background: "linear-gradient(180deg, #151A29 0%, #0E1220 100%)",
				border: `1px solid ${color.line}`,
				boxShadow: "0 60px 140px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)",
				opacity: arrive,
				transform: `translateY(${(1 - arrive) * 40}px)`,
			}}
		>
			<div
				style={{
					position: "relative",
					...thumb,
					borderRadius: 16,
					overflow: "hidden",
					boxShadow: `0 0 0 1px ${color.line}, 0 ${20 * (1 - drop)}px ${50 * (1 - drop)}px rgba(0,0,0,0.6)`,
					opacity: drop,
					transform: `translateY(${(1 - drop) * -46}px) scale(${1.14 - 0.14 * drop})`,
				}}
			>
				<Desk
					lang={lang}
					style={{
						width: frame.width * scale,
						height: frame.height * scale,
						left: -grab.left * scale,
						top: -grab.top * scale,
					}}
				/>
			</div>
			<div
				style={{
					marginTop: 28,
					minHeight: 180,
					fontFamily: font,
					fontSize: 38,
					fontWeight: 500,
					lineHeight: 1.5,
					letterSpacing: "-0.01em",
					color: "rgba(244,246,255,0.9)",
					wordBreak: "keep-all",
				}}
			>
				{typed}
				<span
					style={{
						display: "inline-block",
						width: 4,
						height: 44,
						marginLeft: 6,
						background: color.white,
						verticalAlign: "-8px",
						opacity: caret ? 1 : 0,
					}}
				/>
			</div>
		</div>
	);
};

const Chores: FC<{ t: number; lang: Lang }> = ({ t, lang }) => {
	const lines = [
		{ text: copy.capture, at: cut.paste - 0.05 },
		{ text: copy.paste, at: cut.paste + 0.1 },
		{ text: copy.explain, at: cut.explain + 0.1 },
	];
	const active = t < cut.explain ? 1 : 2;
	const fall = tween(t, cut.erase + 0.6, cut.erase + 1.05, 0, 1, ease.in);
	return (
		<Stage light={0.55 * (1 - fall)}>
			<AbsoluteFill
				style={{
					opacity: 1 - fall,
					transform: `translateY(${fall * 60}px)`,
					filter: fall > 0 ? `blur(${fall * 12}px)` : undefined,
				}}
			>
				<div
					style={{
						position: "absolute",
						left: frame.margin,
						top: 0,
						bottom: 0,
						display: "flex",
						flexDirection: "column",
						justifyContent: "center",
						gap: 26,
					}}
				>
					{lines.map((line, index) => {
						const on = t >= cut.erase || index === active;
						const strike = tween(t, cut.erase + 0.05 + index * 0.13, cut.erase + 0.3 + index * 0.13, 0, 1, ease.out);
						return (
							<Rise key={line.text.en} t={t} at={line.at}>
								<div style={{ display: "flex", alignItems: "baseline", gap: 28 }}>
									<span style={{ ...small, width: 40, color: on ? color.white : color.faint }}>0{index + 1}</span>
									<div style={{ position: "relative" }}>
										<Display
											size={lang === "ko" ? 112 : 124}
											style={{ color: on ? color.white : color.faint, opacity: 1 - 0.65 * strike }}
										>
											{line.text[lang]}
										</Display>
										<span
											style={{
												position: "absolute",
												left: -14,
												right: -14,
												top: "61%",
												height: 8,
												marginTop: -4,
												borderRadius: 4,
												background: color.white,
												transform: `scaleX(${strike})`,
												transformOrigin: "0 50%",
											}}
										/>
									</div>
								</div>
							</Rise>
						);
					})}
				</div>
				<ChatBox t={t} lang={lang} />
				<Keys style={{ position: "absolute", left: 800, top: 164, opacity: tween(t, cut.paste, cut.paste + 0.2, 0, 1) }}>
					{["⌘", "V"].map((cap) => (
						<Keycap key={cap} held={t >= cut.paste + 0.3 && t < cut.paste + 0.6} tone={color.white}>
							{cap}
						</Keycap>
					))}
				</Keys>
			</AbsoluteFill>
		</Stage>
	);
};

/** `rate` 2 plays the same eight seconds in four, for the 20 second cut. */
export const Opening: FC<{ lang: Lang; rate?: number }> = ({ lang, rate = 1 }) => {
	const t = useSeconds() * rate;
	return t < cut.paste ? <Capture t={t} lang={lang} /> : <Chores t={t} lang={lang} />;
};

/** The turn: the film's one sentence, on the beat the music arrives. */
export const Turn: FC<{ lang: Lang }> = ({ lang }) => {
	const t = useSeconds();
	const pop = tween(t, 0.42, 0.85, 0, 1, ease.out);
	const out = turnLength - 0.22;
	const gone = tween(t, out + 0.03, out + 0.25, 0, 1, ease.in);
	return (
		<Stage>
			<div
				style={{
					position: "absolute",
					left: frame.margin,
					top: 0,
					bottom: 0,
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					transform: `scale(${1 + 0.015 * t})`,
					transformOrigin: "0% 50%",
				}}
			>
				<Rise t={t} at={0} out={out}>
					<Display size={64} style={{ fontWeight: 600, color: color.dim, letterSpacing: "-0.02em" }}>
						{copy.dont[lang]}
					</Display>
				</Rise>
				{/* The mark sits beside the line's mask, not inside it: the mask would cut its glow into a box. */}
				<div style={{ display: "flex", alignItems: "center", gap: 36, marginTop: 18 }}>
					<Rise t={t} at={0.06} out={out + 0.03} easing={ease.drama}>
						<Display size={lang === "ko" ? 190 : 250}>{copy.justAsk[lang]}</Display>
					</Rise>
					<Mascot
						size={lang === "ko" ? 176 : 220}
						color={color.sky}
						glow={46 * pop}
						style={{
							opacity: pop * (1 - gone),
							transform: `translateY(${gone * -70}px) scale(${0.6 + 0.4 * pop}) rotate(${(1 - pop) * -18}deg)`,
						}}
					/>
				</div>
			</div>
		</Stage>
	);
};
