import type { FC } from "react";
import { interpolateColors } from "remotion";
import { color, font, frame } from "../lib/design";
import { ease, tween } from "../lib/motion";
import { Rise } from "../film/kit";
import { BEAT } from "./timing";

const lerp = (from: number, to: number, p: number) => from + (to - from) * p;

/**
 * The three chores, from the moment each is said to the title's return. They stack large
 * with their numbers (the launch film's opening device), turn Picky's blue and take a blue
 * name tag (handed over, not crossed out), then fold into a small checklist in the lower
 * left that stays through the case. A row is checked on the beat Picky finishes that chore.
 */
export const ChoreList: FC<{
	t: number;
	chores: readonly string[];
	doer: string;
	/** When each chore starts being said. */
	appear: readonly number[];
	/** When the rows turn blue and take the name tag. */
	handOver: number;
	/** When the rows fold into the checklist. */
	fold: number;
	/** When each row is checked (Infinity: not in this film). */
	checks: readonly number[];
	/** When the list leaves. */
	leave: number;
}> = ({ t, chores, doer, appear, handOver, fold, checks, leave }) => {
	const p = tween(t, fold, fold + 0.8, 0, 1, ease.inOut);
	const gone = tween(t, leave, leave + 0.3, 0, 1, ease.in);
	if (t < (appear[0] ?? 0) || gone >= 1) return null;
	const size = lerp(124, 34, p);
	const gap = lerp(20, 12, p);
	const rowHeight = size * 1.06;
	const height = chores.length * rowHeight + (chores.length - 1) * gap;
	// Centered while it is the picture; anchored to the lower left once it is a checklist.
	const bottom = lerp((frame.height - height) / 2 + 20, 76, p);
	const pad = lerp(0, 26, p);
	const newest = appear.reduce((last, when, index) => (t >= when ? index : last), 0);
	return (
		<div
			style={{
				position: "absolute",
				left: frame.margin - pad,
				bottom: bottom - pad,
				padding: `${pad}px ${pad * 1.25}px ${pad}px ${pad}px`,
				borderRadius: 24,
				background: `rgba(8,11,20,${0.8 * p})`,
				boxShadow: p > 0 ? `0 0 0 1px rgba(244,246,255,${0.12 * p}), 0 30px 80px rgba(0,0,0,${0.45 * p})` : undefined,
				backdropFilter: p > 0 ? `blur(${18 * p}px)` : undefined,
				display: "flex",
				flexDirection: "column",
				gap,
				opacity: 1 - gone,
				transform: `translateY(${gone * 50}px)`,
				filter: gone > 0 ? `blur(${gone * 10}px)` : undefined,
			}}
		>
			{chores.map((chore, index) => {
				const turn = tween(t, handOver + index * (BEAT / 2), handOver + index * (BEAT / 2) + 0.3, 0, 1, ease.out);
				const tag = tween(t, handOver + index * (BEAT / 2), handOver + index * (BEAT / 2) + 0.45, 0, 1, ease.out);
				const done = tween(t, checks[index] ?? Infinity, (checks[index] ?? Infinity) + 0.35, 0, 1, ease.out);
				const before = index === newest || turn > 0 ? color.white : color.dim;
				const tone = interpolateColors(turn, [0, 1], [before, color.sky]);
				const box = lerp(0, 30, p);
				return (
					<Rise key={chore} t={t} at={appear[index] ?? 0}>
						<div style={{ display: "flex", alignItems: "center", height: rowHeight, whiteSpace: "nowrap" }}>
							{/* The check sits where the row's number was, once the list is small. */}
							<svg
								width={box}
								height={box}
								viewBox="0 0 30 30"
								style={{ marginRight: lerp(0, 14, p), opacity: p, flexShrink: 0 }}
							>
								<circle cx={15} cy={15} r={13} fill="none" stroke="rgba(244,246,255,0.32)" strokeWidth={2} />
								<circle cx={15} cy={15} r={14} fill={color.blue} opacity={done} transform={`scale(${0.8 + 0.2 * done})`} style={{ transformOrigin: "15px 15px" }} />
								<path
									d="M8.5 15.5 L13 20 L21.5 10.5"
									fill="none"
									stroke="#fff"
									strokeWidth={3}
									strokeLinecap="round"
									strokeLinejoin="round"
									pathLength={1}
									strokeDasharray={1}
									strokeDashoffset={1 - done}
								/>
							</svg>
							<span
								style={{
									fontFamily: font,
									fontSize: lerp(30, 21, p),
									fontWeight: 600,
									fontFeatureSettings: '"tnum"',
									color: index === newest && turn === 0 ? color.white : color.dim,
									width: lerp(76, 38, p),
									flexShrink: 0,
								}}
							>
								0{index + 1}
							</span>
							<span
								style={{
									fontFamily: font,
									fontSize: size,
									fontWeight: 800,
									letterSpacing: "-0.028em",
									wordSpacing: "0.07em",
									lineHeight: 1.06,
									color: tone,
								}}
							>
								{chore}
							</span>
							<span
								style={{
									marginLeft: lerp(30, 14, p),
									display: "flex",
									// The tag is wiped on from its left edge, like a label being stuck on.
									clipPath: `inset(-40px ${(1 - tag) * 100}% -40px -40px)`,
									transform: `translateX(${(1 - tag) * -24}px)`,
								}}
							>
								<span
									style={{
										fontFamily: font,
										fontSize: lerp(40, 18, p),
										fontWeight: 700,
										letterSpacing: "-0.01em",
										color: "#fff",
										background: color.blue,
										borderRadius: 999,
										padding: `${lerp(8, 4, p)}px ${lerp(22, 10, p)}px`,
										boxShadow: `0 0 ${lerp(40, 14, p)}px rgba(37,99,235,${0.55 * tag})`,
										opacity: tag > 0 ? 1 : 0,
									}}
								>
									{doer}
								</span>
							</span>
						</div>
					</Rise>
				);
			})}
		</div>
	);
};
