import type { FC } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { Grain, Stage } from "../components/Stage";
import { Display } from "../components/Type";
import { color, font, frame, type Lang } from "../lib/design";
import { ease, tween } from "../lib/motion";
import wordmark from "../lib/picky-wordmark.svg";
import { chapters } from "./Cases";
import { clock, copy } from "./copy";
import { Rise, small, useSeconds } from "./kit";

/** The phone: a waiting question answered away from the desk. The screen is the real PWA with sample data. */
export const Phone: FC<{ lang: Lang; length: number }> = ({ lang, length }) => {
	const t = useSeconds();
	const arrive = tween(t, 0, 0.5, 0, 1, ease.out);
	const leave = tween(t, length - 0.18, length, 0, 1, ease.in);
	const screen = { width: 402, height: 778 };
	return (
		<Stage>
			<div
				style={{
					position: "absolute",
					left: 1180,
					top: 76,
					width: screen.width + 28,
					height: screen.height + 62 + 34 + 28,
					boxSizing: "border-box",
					padding: 14,
					borderRadius: 66,
					background: "#0B0D14",
					border: "2px solid rgba(244,246,255,0.22)",
					boxShadow: "0 70px 180px rgba(37,99,235,0.45), 0 30px 80px rgba(0,0,0,0.6)",
					opacity: arrive * (1 - leave),
					transform: `translate(${-leave * 160}px, ${(1 - arrive) * 120}px) rotate(${-5 + 2 * arrive - 0.4 * t}deg)`,
					filter: leave > 0 ? `blur(${leave * 12}px)` : undefined,
				}}
			>
				<div style={{ width: screen.width, borderRadius: 52, overflow: "hidden", background: "#16181D" }}>
					<div
						style={{
							...small,
							height: 62,
							fontSize: 17,
							color: color.white,
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							padding: "8px 36px 0",
							boxSizing: "border-box",
						}}
					>
						<span>{clock.phone[lang].replace(/[^0-9:]/g, "")}</span>
						<span style={{ width: 96, height: 28, borderRadius: 14, background: "#000" }} />
						<span style={{ width: 26, height: 12, borderRadius: 4, border: "1.5px solid rgba(244,246,255,0.7)" }} />
					</div>
					<Img src={staticFile(`shots/${lang}/phone/question.png`)} style={{ display: "block", ...screen }} />
					<div style={{ height: 34, display: "flex", alignItems: "center", justifyContent: "center" }}>
						<span style={{ width: 134, height: 5, borderRadius: 3, background: "rgba(244,246,255,0.75)" }} />
					</div>
				</div>
			</div>
			<div style={{ position: "absolute", left: frame.margin, bottom: 78 }}>
				<Rise t={t} at={0.08} out={length - 0.3}>
					<div style={{ ...small, display: "flex", alignItems: "center", gap: 18 }}>
						<span style={{ color: color.white }}>{chapters.handOff.index}</span>
						<span style={{ width: 44, height: 2, background: color.line }} />
						<span style={{ color: color.white }}>{chapters.handOff.verb[lang]}</span>
						<span style={{ color: color.faint }}>·</span>
						<span>{clock.phone[lang]}</span>
					</div>
				</Rise>
				<Rise t={t} at={0.14} out={length - 0.28} style={{ marginTop: 22 }}>
					<Display size={lang === "ko" ? 84 : 78}>{copy.factPhone[lang]}</Display>
				</Rise>
			</div>
		</Stage>
	);
};

// The setup window in the three setup shots, in desktop points.
const setupWindow = { left: 450, top: 154, width: 1021, height: 721 };
const setupShots = ["setup-1-connect", "setup-2-five-of-five", "setup-3-ready"];

/** Setup, last: three real screens of the three steps, as proof that starting is short. */
export const Setup: FC<{ lang: Lang; length: number }> = ({ lang, length }) => {
	const t = useSeconds();
	const steps = copy.steps[lang].split("|");
	const width = 536;
	const scale = width / setupWindow.width;
	const out = tween(t, length - 0.2, length, 0, 1, ease.in);
	return (
		<Stage light={0.9}>
			<AbsoluteFill style={{ opacity: 1 - out, transform: `scale(${1 + 0.05 * out})` }}>
				<div style={{ position: "absolute", left: frame.margin, top: 150 }}>
					<Rise t={t} at={0.02}>
						<Display size={lang === "ko" ? 78 : 62}>{copy.setup[lang]}</Display>
					</Rise>
				</div>
				{setupShots.map((shot, index) => {
					const at = 0.12 + index * 0.25;
					const arrive = tween(t, at, at + 0.5, 0, 1, ease.out);
					return (
						<div
							key={shot}
							style={{
								position: "absolute",
								left: frame.margin + index * (width + 36),
								top: 360,
								opacity: arrive,
								transform: `translateY(${(1 - arrive) * 70}px)`,
							}}
						>
							<div style={{ ...small, display: "flex", gap: 14, marginBottom: 18 }}>
								<span style={{ color: color.sky }}>{index + 1}</span>
								<span style={{ color: color.white }}>{steps[index]}</span>
							</div>
							<div
								style={{
									position: "relative",
									width,
									height: setupWindow.height * scale,
									borderRadius: 14,
									overflow: "hidden",
									boxShadow: "0 0 0 1px rgba(244,246,255,0.16), 0 40px 100px rgba(0,0,0,0.55)",
								}}
							>
								<Img
									src={staticFile(`shots/${lang}/${shot}.png`)}
									style={{
										position: "absolute",
										width: frame.width * scale,
										height: frame.height * scale,
										left: -setupWindow.left * scale,
										top: -setupWindow.top * scale,
									}}
								/>
							</div>
						</div>
					);
				})}
			</AbsoluteFill>
		</Stage>
	);
};

/** The end card. The room was dark all film; the brand arrives in its own light. */
export const End: FC<{ lang: Lang }> = ({ lang }) => {
	const t = useSeconds();
	const open = tween(t, 0, 0.7, 0, 1, ease.drama);
	const pill = tween(t, 0.75, 1.25, 0, 1, ease.out);
	return (
		<AbsoluteFill style={{ backgroundColor: color.ink }}>
			<AbsoluteFill
				style={{
					background: `linear-gradient(135deg, ${color.aqua[0]} 0%, ${color.aqua[1]} 48%, ${color.aqua[2]} 100%)`,
					clipPath: `circle(${open * 1250}px at 50% 50%)`,
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				<AbsoluteFill
					style={{
						background: "radial-gradient(1100px 760px at 22% 12%, rgba(255,255,255,0.34), rgba(255,255,255,0) 64%)",
					}}
				/>
				<div style={{ display: "flex", flexDirection: "column", alignItems: "center", transform: `scale(${1 + 0.012 * t})` }}>
					<Rise t={t} at={0.2} easing={ease.drama}>
						<div
							style={{
								width: 860,
								height: 227,
								background: "#fff",
								WebkitMaskImage: `url(${wordmark})`,
								WebkitMaskSize: "contain",
								WebkitMaskRepeat: "no-repeat",
								WebkitMaskPosition: "center",
							}}
						/>
					</Rise>
					<Rise t={t} at={0.5} style={{ marginTop: 34 }}>
						<Display size={46} style={{ fontWeight: 600, letterSpacing: "-0.02em", color: "rgba(255,255,255,0.94)" }}>
							{copy.category[lang]}
						</Display>
					</Rise>
					<div
						style={{
							marginTop: 62,
							display: "flex",
							alignItems: "center",
							gap: 22,
							padding: "22px 40px",
							borderRadius: 999,
							background: "#fff",
							fontFamily: font,
							fontSize: 36,
							fontWeight: 700,
							color: color.blue,
							boxShadow: "0 30px 70px rgba(10,30,110,0.35)",
							opacity: pill,
							transform: `translateY(${(1 - pill) * 30}px) scale(${0.94 + 0.06 * pill})`,
						}}
					>
						<span>picky.day</span>
						<span style={{ width: 2, height: 30, background: "rgba(37,99,235,0.25)" }} />
						<span style={{ fontWeight: 600 }}>{copy.download[lang]}</span>
					</div>
				</div>
				<Grain opacity={0.05} />
			</AbsoluteFill>
		</AbsoluteFill>
	);
};
