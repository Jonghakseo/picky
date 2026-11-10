import type { CSSProperties, FC } from "react";

/** Picky's cursor mark (Picky/Assets.xcassets/PickyCursorNormal), drawn so it can take any color and size. */
export const Mascot: FC<{ size: number; color: string; glow?: number; style?: CSSProperties }> = ({
	size,
	color,
	glow = 0,
	style,
}) => (
	<svg
		width={size}
		height={size}
		viewBox="0 0 512 512"
		style={{ filter: glow > 0 ? `drop-shadow(0 0 ${glow}px ${color})` : undefined, overflow: "visible", ...style }}
	>
		<polyline
			points="102.5 245.67 193.23 367.37 425.04 214.01"
			fill="none"
			stroke={color}
			strokeWidth={80}
			strokeLinecap="round"
			strokeMiterlimit={10}
		/>
		<ellipse cx={187.47} cy={158.58} rx={40} ry={50} fill={color} />
		<ellipse cx={295.91} cy={158.58} rx={40} ry={50} fill={color} />
	</svg>
);
