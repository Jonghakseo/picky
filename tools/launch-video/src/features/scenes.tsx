import type { CSSProperties, FC, ReactNode } from "react";
import { AbsoluteFill, interpolateColors } from "remotion";
import { Grain, Stage } from "../components/Stage";
import { Display, Keycap, Keys } from "../components/Type";
import { color, font, frame } from "../lib/design";
import { ease, tween } from "../lib/motion";
import wordmark from "../lib/picky-wordmark.svg";
import { Scrim, spoken } from "../film/kit";
import { BEAT, flat } from "./timing";

/**
 * A word rising into place, like the launch film's Rise, except that its first frame already
 * shows more than half of the letters: a frame held at the moment a word arrives reads as type,
 * not as a thin line of tops.
 */
export const Lift: FC<{ t: number; at: number; out?: number; children: ReactNode; style?: CSSProperties }> = ({
	t,
	at,
	out,
	children,
	style,
}) => {
	const arrive = 0.78 + 0.22 * tween(t, at, at + 0.4, 0, 1, ease.out);
	const leave = out === undefined ? 0 : tween(t, out, out + 0.28, 0, 1, ease.in);
	return (
		<div style={{ overflow: "hidden", paddingBottom: "0.14em", marginBottom: "-0.14em", ...style }}>
			<div style={{ transform: `translateY(${(1 - arrive) * 108 - leave * 108}%)`, opacity: t < at ? 0 : 1 }}>{children}</div>
		</div>
	);
};

/** Size of the title: two lines, what on the first and how on the second. */
export const TITLE_SIZE = 200;

/**
 * The title's lines, each a list of words. Korean: the thing on the first line, the how on the
 * second. A title that carries its own line breaks (the English ones: "How to get / proof of /
 * employment") keeps them.
 */
const titleLines = (text: string): string[][] => {
	if (text.includes("\n")) return text.split("\n").map((line) => line.split(" "));
	const pieces = text.split(" ");
	return [pieces.slice(0, 1), pieces.slice(1)];
};

/**
 * How wide a line of the display type runs, in ems. Hangul is about one em a letter. Latin
 * letters differ too much for one number, so they are grouped by width (measured on Paperlogy
 * 800 with the display type's letter and word spacing).
 */
function ems(line: string): number {
	let total = 0;
	for (const letter of line) {
		if (/[가-힣]/.test(letter)) total += 0.95;
		else if (letter === " ") total += 0.33;
		else if ("ijl.,:;'!|‘’".includes(letter)) total += 0.3;
		else if ("ftr“”".includes(letter)) total += 0.44;
		else if ("mw".includes(letter)) total += 0.95;
		else if ("MW".includes(letter)) total += 1.03;
		else if (/[A-Z]/.test(letter)) total += 0.75;
		else total += 0.63;
	}
	return total;
}
const hasHangul = (text: string) => /[가-힣]/.test(text);

/**
 * The size of what the user says or presses. Korean keeps the films' size. A Latin sentence is
 * longer in ems, so it is brought down until it sits on `lines` lines of `width`, with room for
 * the wrap not to be exact.
 */
export function mineSize(text: string, lines: number, width = 1560): number {
	if (hasHangul(text)) return MINE_SIZE;
	return Math.max(84, Math.min(MINE_SIZE, Math.floor((lines * width * (lines > 1 ? 0.82 : 1)) / ems(text))));
}

/**
 * The title in two lines, a word at a time as it is said: the thing on the first line
 * (재직증명서, 견적서, 회의록, PR), the how on the second (떼는 법, 비교하는 법...).
 */
export const Title: FC<{ t: number; text: string; appear: readonly number[]; out?: number; size?: number }> = ({
	t,
	text,
	appear,
	out,
	size = TITLE_SIZE,
}) => {
	const lines = titleLines(text);
	let index = 0;
	return (
		<div style={{ display: "flex", flexDirection: "column", rowGap: size * 0.02 }}>
			{lines.map((line, row) => (
				<div key={row} style={{ display: "flex", columnGap: size * 0.24 }}>
					{line.map((piece) => {
						const at = appear[index] ?? appear.at(-1) ?? 0;
						const leave = out === undefined ? undefined : out + index * 0.03;
						index += 1;
						return (
							<Lift key={piece + index} t={t} at={at} out={leave}>
								<Display size={size} style={{ lineHeight: 1.02 }}>
									{piece}
								</Display>
							</Lift>
						);
					})}
				</div>
			))}
		</div>
	);
};

/** Size of what the user says or presses in bars 6 to 8 (and B's second sentence): the launch film's amber lines, larger. */
export const MINE_SIZE = 130;

/** A sentence written at a speaking pace, in amber, its layout fixed from the start (the launch film's Spoken). */
export const Said: FC<{ t: number; text: string; from: number; to: number; out?: number; size?: number; quote?: [string, string] }> = ({
	t,
	text,
	from,
	to,
	out = Infinity,
	size = MINE_SIZE,
	quote = ["“", "”"],
}) => {
	const full = `${quote[0]}${text}${quote[1]}`;
	const said = Array.from(spoken(full, t, from, to)).length;
	const leave = tween(t, out, out + 0.25, 0, 1, ease.in);
	return (
		<Display
			size={size}
			style={{ color: color.amber, maxWidth: 1560, textWrap: "balance", lineHeight: 1.08, opacity: 1 - leave, transform: `translateY(${-18 * leave}px)` }}
		>
			{Array.from(full).map((letter, index) => (
				<span key={index} style={{ opacity: index < said ? 1 : 0 }}>
					{letter}
				</span>
			))}
		</Display>
	);
};

/**
 * Keys held while speaking: amber is Picky's shortcut (brief section 6). With `taps`, each cap is
 * struck once at its own time instead (Quick Input's two presses of Control).
 */
export const HeldKeys: FC<{ t: number; caps: readonly string[]; from: number; to: number; show: number; taps?: readonly number[] }> = ({
	t,
	caps,
	from,
	to,
	show,
	taps,
}) => (
	<Keys style={{ opacity: tween(t, show, show + 0.2, 0, 1) }}>
		{caps.map((cap, index) => {
			const tap = taps?.[index];
			const held = tap === undefined ? t >= from && t < to : t >= tap && t < tap + 0.14;
			return (
				<Keycap key={index} held={held} tone={color.amber}>
					{cap}
				</Keycap>
			);
		})}
	</Keys>
);

/** Where the words of bars 6 to 8 end, measured from the bottom: clear of the checklist's top (about 820 px down). */
export const MINE_BOTTOM = 300;

/** The words of bars 6 to 8 sit in the lower left, above the checklist, over a darkened corner. */
export const MineWords: FC<{ children: ReactNode }> = ({ children }) => (
	<>
		<Scrim />
		<AbsoluteFill
			style={{ background: "linear-gradient(to right, rgba(5,7,14,0.86) 0%, rgba(5,7,14,0.62) 40%, rgba(5,7,14,0) 72%)" }}
		/>
		<div style={{ position: "absolute", left: frame.margin, bottom: MINE_BOTTOM, width: 1600 }}>{children}</div>
	</>
);

/** Something the user presses, named in amber: C's ‘기록 시작’, D's ‘이 PR 자동관리’. */
export const Pressed: FC<{ t: number; name: string; at: number; press: number }> = ({ t, name, at, press }) => {
	const down = t >= press && t < press + 0.16;
	const glow = tween(t, press, press + 0.9, 1, 0.35, ease.out) * (t >= press ? 1 : 0);
	return (
		<div>
			<Lift t={t} at={at}>
				<Display
					size={mineSize(`‘${name}’`, 2)}
					style={{
						// A glow would be cut into a box by the rising mask; the press shows as a lighter amber instead.
						color: interpolateColors(glow, [0.35, 1], [color.amber, "#FFD38A"]),
						transform: `translateY(${down ? 4 : 0}px)`,
						// A long name (‘Manage this PR automatically’) takes two even lines.
						maxWidth: 1560,
						textWrap: "balance",
					}}
				>
					‘{name}’
				</Display>
			</Lift>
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
				{/* The first line on the bar, the rest a beat later. */}
				<Title t={t} text={text} appear={titleLines(text).flatMap((line, row) => line.map(() => (row === 0 ? 0 : BEAT)))} />
			</div>
		</Stage>
	);
};

/**
 * The answer, on the frame the music stops. The room turns to the brand's light like the
 * launch film's end card; the title drops to a small line and the answer is the biggest thing
 * in the film. Type stays left-aligned; the wordmark and the download sit at the bottom.
 */
export const AnswerCard: FC<{ t: number; title: string; answer: string; download: string }> = ({ t, title, answer, download }) => {
	const land = tween(t, 0, 0.5, 0, 1, ease.out);
	// Korean answers are one line of Hangul and a period (the period and a space run 0.32 em). A Latin
	// answer may break into lines of its own: its longest line sets the size.
	const widest = hasHangul(answer)
		? Array.from(answer).reduce((sum, letter) => sum + (/[가-힣]/.test(letter) ? 0.95 : 0.32), 0)
		: Math.max(...answer.split("\n").map(ems));
	const size = Math.min(400, Math.floor(1640 / widest));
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
						{flat(title)}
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

