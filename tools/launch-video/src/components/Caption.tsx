import type { CSSProperties, FC } from "react";
import { brand } from "../lib/brand";
import { ease, tween } from "../lib/motion";

/**
 * A line that arrives word by word and leaves as one. Each word moves on three
 * properties at once (opacity, rise, blur): one alone reads as a slideshow.
 */
export const Caption: FC<{
	seconds: number;
	text: string;
	from: number;
	to: number;
	size?: number;
	weight?: number;
	stagger?: number;
	style?: CSSProperties;
}> = ({ seconds, text, from, to, size = 54, weight = 700, stagger = 0.07, style }) => {
	if (seconds < from || seconds > to) return null;
	const leave = tween(seconds, to - 0.3, to, 0, 1, ease.in);
	const words = text.split(" ");
	return (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				justifyContent: "center",
				gap: `0 ${size * 0.26}px`,
				fontFamily: brand.font,
				fontSize: size,
				fontWeight: weight,
				letterSpacing: "-0.02em",
				lineHeight: 1.22,
				color: brand.ink,
				opacity: 1 - leave,
				transform: `translateY(${-14 * leave}px)`,
				filter: `blur(${8 * leave}px)`,
				...style,
			}}
		>
			{words.map((word, index) => {
				const start = from + index * stagger;
				const arrive = tween(seconds, start, start + 0.5, 0, 1, ease.out);
				return (
					<span
						key={`${word}-${index}`}
						style={{
							display: "inline-block",
							opacity: arrive,
							transform: `translateY(${(1 - arrive) * 26}px)`,
							filter: `blur(${(1 - arrive) * 10}px)`,
						}}
					>
						{word}
					</span>
				);
			})}
		</div>
	);
};
