import type { FC, ReactNode } from "react";
import { AbsoluteFill, interpolateColors } from "remotion";
import { Grain, Stage } from "../components/Stage";
import { Display, Keycap, Keys } from "../components/Type";
import { color, font, frame } from "../lib/design";
import { ease, tween } from "../lib/motion";
import wordmark from "../lib/picky-wordmark.svg";
import { Rise, Scrim, small, spoken } from "../film/kit";
import { BEAT } from "./timing";

/** The title, a word at a time as it is said. `size` 170 holds every film's title on one line. */
export const Title: FC<{ t: number; text: string; appear: readonly number[]; out?: number; size?: number }> = ({
	t,
	text,
	appear,
	out,
	size = 170,
}) => {
	const pieces = text.split(" ");
	return (
		<div style={{ display: "flex", flexWrap: "wrap", columnGap: size * 0.26 }}>
			{pieces.map((piece, index) => (
				<Rise key={index} t={t} at={appear[index] ?? appear.at(-1) ?? 0} out={out === undefined ? undefined : out + index * 0.03} easing={ease.drama}>
					<Display size={size}>{piece}</Display>
				</Rise>
			))}
		</div>
	);
};

/** A sentence written at a speaking pace, in amber, its layout fixed from the start (the launch film's Spoken). */
export const Said: FC<{ t: number; text: string; from: number; to: number; out?: number; size?: number; quote?: [string, string] }> = ({
	t,
	text,
	from,
	to,
	out = Infinity,
	size = 84,
	quote = ["“", "”"],
}) => {
	const full = `${quote[0]}${text}${quote[1]}`;
	const said = Array.from(spoken(full, t, from, to)).length;
	const leave = tween(t, out, out + 0.25, 0, 1, ease.in);
	return (
		<Display
			size={size}
			style={{ color: color.amber, maxWidth: 1180, textWrap: "balance", opacity: 1 - leave, transform: `translateY(${-18 * leave}px)` }}
		>
			{Array.from(full).map((letter, index) => (
				<span key={index} style={{ opacity: index < said ? 1 : 0 }}>
					{letter}
				</span>
			))}
		</Display>
	);
};

/** Keys held while speaking: amber is Picky's shortcut (brief section 6). */
export const HeldKeys: FC<{ t: number; caps: readonly string[]; from: number; to: number; show: number }> = ({ t, caps, from, to, show }) => (
	<Keys style={{ opacity: tween(t, show, show + 0.2, 0, 1) }}>
		{caps.map((cap) => (
			<Keycap key={cap} held={t >= from && t < to} tone={color.amber}>
				{cap}
			</Keycap>
		))}
	</Keys>
);

/** The words of bars 6 to 8 sit in the lower left, above the checklist, over a darkened corner. */
export const MineWords: FC<{ children: ReactNode }> = ({ children }) => (
	<>
		<Scrim />
		<AbsoluteFill
			style={{ background: "linear-gradient(to right, rgba(5,7,14,0.82) 0%, rgba(5,7,14,0.5) 34%, rgba(5,7,14,0) 58%)" }}
		/>
		<div style={{ position: "absolute", left: frame.margin, bottom: 268, width: 1300 }}>{children}</div>
	</>
);

/** Something the user presses, named in amber: C's ‘기록 시작’, D's ‘이 PR 자동관리’. */
export const Pressed: FC<{ t: number; name: string; at: number; press: number; note?: string }> = ({ t, name, at, press, note }) => {
	const down = t >= press && t < press + 0.16;
	const glow = tween(t, press, press + 0.9, 1, 0.35, ease.out) * (t >= press ? 1 : 0);
	return (
		<div>
			<Rise t={t} at={at}>
				<Display
					size={110}
					style={{
						// A glow would be cut into a box by the rising mask; the press shows as a lighter amber instead.
						color: interpolateColors(glow, [0.35, 1], [color.amber, "#FFD38A"]),
						transform: `translateY(${down ? 4 : 0}px)`,
					}}
				>
					‘{name}’
				</Display>
			</Rise>
			{note ? (
				<Rise t={t} at={at + BEAT} style={{ marginTop: 22 }}>
					<div style={{ ...small }}>{note}</div>
				</Rise>
			) : null}
		</div>
	);
};

/** The title back on the dark stage for the last two bars; the drum fill of bar 24 pushes it in a beat at a time. */
export const TitleReturn: FC<{ t: number; text: string; fill: number; children?: ReactNode }> = ({ t, text, fill, children }) => {
	let punch = 0;
	for (let beat = 0; beat < 4; beat += 1) punch += tween(t, fill + beat * BEAT, fill + beat * BEAT + 0.2, 0, 1, ease.out);
	return (
		<Stage light={0.8 + 0.08 * punch}>
			{children}
			<AbsoluteFill
				style={{ background: "linear-gradient(to right, rgba(5,7,14,0.9) 0%, rgba(5,7,14,0.62) 48%, rgba(5,7,14,0.15) 85%)" }}
			/>
			<div
				style={{
					position: "absolute",
					left: frame.margin,
					top: 0,
					bottom: 0,
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					transform: `scale(${1 + 0.006 * t + 0.018 * punch})`,
					transformOrigin: "0% 50%",
				}}
			>
				<Title t={t} text={text} appear={[0, BEAT]} />
			</div>
		</Stage>
	);
};

/**
 * The answer, on the frame the music stops. The room turns to the brand's light like the
 * launch film's end card; the title drops to a small line and the answer is the biggest thing
 * in the film. Type stays left-aligned; the wordmark and the download sit at the bottom.
 */
export const AnswerCard: FC<{ t: number; title: string; answer: string; note: string; download: string }> = ({
	t,
	title,
	answer,
	note,
	download,
}) => {
	const land = tween(t, 0, 0.5, 0, 1, ease.out);
	const ems = Array.from(answer).reduce((sum, letter) => sum + (/[가-힣]/.test(letter) ? 0.95 : 0.32), 0);
	const size = Math.min(400, Math.floor(1640 / ems));
	const mark = tween(t, BEAT, BEAT + 0.5, 0, 1, ease.out);
	const pill = tween(t, BEAT * 2, BEAT * 2 + 0.5, 0, 1, ease.out);
	return (
		<AbsoluteFill
			style={{ background: `linear-gradient(135deg, ${color.aqua[0]} 0%, ${color.aqua[1]} 48%, ${color.aqua[2]} 100%)` }}
		>
			<AbsoluteFill
				style={{ background: "radial-gradient(1200px 820px at 18% 14%, rgba(255,255,255,0.34), rgba(255,255,255,0) 64%)" }}
			/>
			<AbsoluteFill style={{ transform: `scale(${1 + 0.01 * t})`, transformOrigin: "0% 40%" }}>
				<div style={{ position: "absolute", left: frame.margin, top: 150 }}>
					<Display size={64} style={{ fontWeight: 700, letterSpacing: "-0.02em", color: "rgba(255,255,255,0.86)" }}>
						{title}
					</Display>
					<div style={{ marginTop: 10, transform: `translateY(${(1 - land) * 26}px) scale(${1.035 - 0.035 * land})`, transformOrigin: "0% 70%" }}>
						<Display size={size} style={{ color: "#fff", textShadow: "0 30px 90px rgba(10,30,110,0.28)" }}>
							{answer}
						</Display>
					</div>
				</div>
				<div style={{ position: "absolute", left: frame.margin, bottom: 96 }}>
					<div
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 22,
							padding: "20px 36px",
							borderRadius: 999,
							background: "#fff",
							fontFamily: font,
							fontSize: 34,
							fontWeight: 700,
							color: color.blue,
							boxShadow: "0 30px 70px rgba(10,30,110,0.32)",
							opacity: pill,
							transform: `translateY(${(1 - pill) * 30}px)`,
						}}
					>
						<span>picky.day</span>
						<span style={{ width: 2, height: 28, background: "rgba(37,99,235,0.25)" }} />
						<span style={{ fontWeight: 600 }}>{download}</span>
					</div>
					<Rise t={t} at={BEAT * 3} style={{ marginTop: 28 }}>
						<div style={{ ...small, color: "rgba(255,255,255,0.88)" }}>{note}</div>
					</Rise>
				</div>
				<div
					style={{
						position: "absolute",
						right: frame.margin,
						bottom: 104,
						opacity: mark,
						transform: `translateY(${(1 - mark) * 40}px)`,
					}}
				>
					<div
						style={{
							width: 520,
							height: 137,
							background: "#fff",
							WebkitMaskImage: `url(${wordmark})`,
							WebkitMaskSize: "contain",
							WebkitMaskRepeat: "no-repeat",
							WebkitMaskPosition: "right center",
						}}
					/>
				</div>
			</AbsoluteFill>
			<Grain opacity={0.05} />
		</AbsoluteFill>
	);
};

