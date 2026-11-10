import type { CSSProperties, FC, ReactNode } from "react";
import { color, font } from "../lib/design";

/** A statement. Heavy, tight, never centered under a picture like a subtitle. */
export const Display: FC<{ size: number; children: ReactNode; style?: CSSProperties }> = ({ size, children, style }) => (
	<div
		style={{
			fontFamily: font,
			fontSize: size,
			fontWeight: 800,
			letterSpacing: "-0.028em",
			// Paperlogy's word space is narrow once the letters are tightened; Latin words ran together.
			wordSpacing: "0.07em",
			lineHeight: 1.06,
			color: color.white,
			whiteSpace: "pre-line",
			wordBreak: "keep-all",
			...style,
		}}
	>
		{children}
	</div>
);

/** The small line that names a scene: a step number, a rule, a few words. */
export const Label: FC<{ index?: string; children: ReactNode; tone?: string; style?: CSSProperties }> = ({
	index,
	children,
	tone = color.dim,
	style,
}) => (
	<div
		style={{
			display: "flex",
			alignItems: "center",
			gap: 18,
			fontFamily: font,
			fontSize: 28,
			fontWeight: 600,
			letterSpacing: "0.01em",
			color: tone,
			fontFeatureSettings: '"tnum"',
			...style,
		}}
	>
		{index ? <span style={{ color: color.white }}>{index}</span> : null}
		{index ? <span style={{ width: 44, height: 2, background: color.line }} /> : null}
		<span>{children}</span>
	</div>
);

/** A key on the keyboard. `held` is the one being pressed. */
export const Keycap: FC<{ children: ReactNode; held?: boolean; tone?: string; wide?: boolean }> = ({
	children,
	held = false,
	tone = color.sky,
	wide = false,
}) => (
	<div
		style={{
			minWidth: wide ? 96 : 64,
			height: 64,
			padding: "0 16px",
			boxSizing: "border-box",
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			borderRadius: 16,
			fontFamily: font,
			fontSize: 28,
			fontWeight: 600,
			color: held ? color.ink : color.white,
			background: held ? tone : "linear-gradient(180deg, #1D2334 0%, #111522 100%)",
			border: `1px solid ${held ? "rgba(255,255,255,0.5)" : "rgba(244,246,255,0.16)"}`,
			boxShadow: held
				? `0 0 44px ${tone}99, inset 0 1px 0 rgba(255,255,255,0.5)`
				: "0 3px 0 #06080F, 0 14px 30px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.10)",
			transform: held ? "translateY(3px)" : undefined,
		}}
	>
		{children}
	</div>
);

export const Keys: FC<{ children: ReactNode; style?: CSSProperties }> = ({ children, style }) => (
	<div style={{ display: "flex", gap: 10, alignItems: "center", ...style }}>{children}</div>
);
