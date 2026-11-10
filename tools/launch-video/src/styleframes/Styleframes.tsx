import type { FC } from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from "remotion";
import { Mascot } from "../components/Mascot";
import { Arrow, Plate } from "../components/Plate";
import { Grain, Stage } from "../components/Stage";
import { Display, Keycap, Keys, Label } from "../components/Type";
import { color, font, frame, type Copy, type Lang } from "../lib/design";
import wordmark from "../lib/picky-wordmark.svg";

// Six key frames of the film, composed before anything moves. They fix the
// look: layout, type, color, how a screen sits in the frame. See docs/brief.md.
// The Picky bubbles laid over the plate here are stand-ins from
// tools/product-content; the film replaces them with shots of a real answer.

const copy = {
	capture: { ko: "캡처하고", en: "Capture." },
	paste: { ko: "붙여넣고", en: "Paste." },
	explain: { ko: "설명하고", en: "Explain." },
	typed: {
		ko: "이 표에서 거래처별 매출 합계를 보고 싶어. 지금 삽입 메뉴를 열어 둔 상태인데, 여기서 뭘 눌러야 하는지 모르겠어. 첨부한 화면을 보면",
		en: "I want the sales total per client in this sheet. The Insert menu is open right now, but I can't tell which item to click. In the attached screenshot",
	},
	dont: { ko: "캡처해서 붙여넣지 마세요.", en: "Skip the screenshot." },
	ask: { ko: "그냥 물어보세요.", en: "Just ask." },
	byVoice: { ko: "누른 채 말하기", en: "Hold and speak" },
	question: { ko: "“거래처별 매출 합계를\n보려면 어디 눌러?”", en: "“Where do I click\nfor sales per client?”" },
	answerLabel: { ko: "눌러야 할 메뉴 옆에", en: "Next to the item to click" },
	answer: { ko: "답은\n화면 위에 바로", en: "Answers\non the screen" },
	note: { ko: "이 항목을 눌러 피벗 테이블을 만드세요.", en: "Click this item to make a pivot table." },
	category: { ko: "보고 있는 화면에서 바로 묻는 Mac 앱", en: "A Mac app for asking about what is on your screen" },
	download: { ko: "macOS용 다운로드", en: "Download for macOS" },
} satisfies Record<string, Copy>;

const sheet = (lang: Lang) => `shots/${lang}/sheet-menu.png`;
const layer = (lang: Lang, name: string) => staticFile(`shots/${lang}/layers/${name}.png`);

// The region a screenshot would grab, in plate points.
const grab = { left: 270, top: 132, width: 1180, height: 520 };

const Crosshair: FC<{ x: number; y: number; label: string }> = ({ x, y, label }) => (
	<>
		<svg width={56} height={56} viewBox="0 0 56 56" style={{ position: "absolute", left: x - 28, top: y - 28 }}>
			<g stroke="#fff" strokeWidth={2} strokeLinecap="round" style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.6))" }}>
				<line x1={28} y1={2} x2={28} y2={20} />
				<line x1={28} y1={36} x2={28} y2={54} />
				<line x1={2} y1={28} x2={20} y2={28} />
				<line x1={36} y1={28} x2={54} y2={28} />
				<circle cx={28} cy={28} r={7} fill="none" />
			</g>
		</svg>
		<div
			style={{
				position: "absolute",
				left: x + 22,
				top: y + 22,
				padding: "6px 10px",
				borderRadius: 8,
				background: "rgba(5,7,14,0.82)",
				fontFamily: font,
				fontSize: 20,
				fontWeight: 600,
				color: color.white,
				fontFeatureSettings: '"tnum"',
			}}
		>
			{label}
		</div>
	</>
);

/** 01. The ritual begins: the screen you are stuck on, about to be cut out. */
const Ritual: FC<{ lang: Lang }> = ({ lang }) => (
	<AbsoluteFill style={{ backgroundColor: color.ink }}>
		<Plate src={sheet(lang)} imageStyle={{ filter: "saturate(0.12) brightness(0.34)" }} />
		<AbsoluteFill style={{ background: "linear-gradient(to top, rgba(5,7,14,0.94) 6%, rgba(5,7,14,0) 46%)" }} />
		<div
			style={{
				position: "absolute",
				...grab,
				overflow: "hidden",
				boxShadow: "0 0 0 1.5px rgba(255,255,255,0.95), 0 40px 110px rgba(0,0,0,0.6)",
			}}
		>
			<Plate src={sheet(lang)} style={{ left: -grab.left, top: -grab.top }} />
		</div>
		<Crosshair x={grab.left + grab.width} y={grab.top + grab.height} label={`${grab.width} × ${grab.height}`} />
		<div style={{ position: "absolute", left: frame.margin, bottom: 84 }}>
			<Label index="01">
				<Keys>
					<Keycap held tone={color.white}>⌘</Keycap>
					<Keycap held tone={color.white}>⇧</Keycap>
					<Keycap held tone={color.white}>4</Keycap>
				</Keys>
			</Label>
			<Display size={156} style={{ marginTop: 22 }}>
				{copy.capture[lang]}
			</Display>
		</div>
		<Grain />
	</AbsoluteFill>
);

/** 03. Still explaining. The list of chores is the picture. */
const Explain: FC<{ lang: Lang }> = ({ lang }) => (
	<Stage light={0.55}>
		<div style={{ position: "absolute", left: frame.margin, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 26 }}>
			{[copy.capture, copy.paste, copy.explain].map((line, index) => (
				<div key={line.en} style={{ display: "flex", alignItems: "baseline", gap: 28 }}>
					<span
						style={{
							fontFamily: font,
							fontSize: 28,
							fontWeight: 600,
							color: index === 2 ? color.white : color.faint,
							fontFeatureSettings: '"tnum"',
							width: 40,
						}}
					>
						0{index + 1}
					</span>
					<Display size={112} style={{ color: index === 2 ? color.white : color.faint }}>
						{line[lang]}
					</Display>
				</div>
			))}
		</div>
		<div
			style={{
				position: "absolute",
				left: 800,
				top: 268,
				width: 1000,
				borderRadius: 34,
				background: "linear-gradient(180deg, #151A29 0%, #0E1220 100%)",
				border: `1px solid ${color.line}`,
				boxShadow: "0 60px 140px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)",
				padding: 34,
				boxSizing: "border-box",
			}}
		>
			<div style={{ position: "relative", width: 300, height: 156 }}>
				<Plate
					src={sheet(lang)}
					width={300}
					height={156}
					radius={16}
					camera={{ x: grab.left + grab.width / 2, y: grab.top + grab.height / 2, zoom: 300 / grab.width }}
					style={{ boxShadow: `0 0 0 1px ${color.line}` }}
				/>
			</div>
			<div
				style={{
					marginTop: 28,
					fontFamily: font,
					fontSize: 38,
					fontWeight: 500,
					lineHeight: 1.5,
					letterSpacing: "-0.01em",
					color: "rgba(244,246,255,0.9)",
					wordBreak: "keep-all",
				}}
			>
				{copy.typed[lang]}
				<span
					style={{
						display: "inline-block",
						width: 4,
						height: 44,
						marginLeft: 8,
						background: color.white,
						verticalAlign: "-8px",
					}}
				/>
			</div>
			<div style={{ display: "flex", justifyContent: "flex-end", marginTop: 26 }}>
				<div
					style={{
						width: 60,
						height: 60,
						borderRadius: 30,
						background: "rgba(244,246,255,0.14)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						color: color.dim,
						fontFamily: font,
						fontSize: 30,
						fontWeight: 700,
					}}
				>
					↑
				</div>
			</div>
		</div>
	</Stage>
);

/** The turn. Everything before it was noise. */
const Turn: FC<{ lang: Lang }> = ({ lang }) => (
	<Stage>
		<div style={{ position: "absolute", left: frame.margin, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
			<Display size={64} style={{ fontWeight: 600, color: color.dim, letterSpacing: "-0.02em" }}>
				{copy.dont[lang]}
			</Display>
			<div style={{ display: "flex", alignItems: "center", gap: 36, marginTop: 22 }}>
				<Display size={lang === "ko" ? 190 : 250}>{copy.ask[lang]}</Display>
				<Mascot size={lang === "ko" ? 176 : 220} color={color.sky} glow={46} />
			</div>
		</div>
	</Stage>
);

/** The ask: one held shortcut, one spoken line, on the screen you were stuck on. */
const Ask: FC<{ lang: Lang }> = ({ lang }) => (
	<Stage>
		<div style={{ position: "absolute", left: 690, top: 24, width: 1500, height: 844, perspective: 2600, perspectiveOrigin: "0% 50%" }}>
			<Plate
				src={sheet(lang)}
				width={1500}
				height={844}
				radius={20}
				style={{
					transform: "rotateY(-17deg) rotateX(5deg)",
					transformOrigin: "0% 50%",
					boxShadow: "0 0 0 1px rgba(244,246,255,0.16), 0 80px 200px rgba(37,99,235,0.42), 0 30px 80px rgba(0,0,0,0.6)",
				}}
			>
				<Arrow x={742} y={500} scale={1.3} />
				<Img src={layer(lang, "cursor-listening")} style={{ position: "absolute", left: 762, top: 512, width: 63, height: 63 }} />
				<Img src={layer(lang, "voice")} style={{ position: "absolute", left: 770, top: 566, width: 290, height: 91 }} />
			</Plate>
		</div>
		<AbsoluteFill
			style={{ background: "radial-gradient(1700px 760px at 8% 104%, rgba(5,7,14,0.98) 42%, rgba(5,7,14,0) 78%)" }}
		/>
		<div style={{ position: "absolute", left: frame.margin, bottom: 84 }}>
			<Label>
				<Keys>
					<Keycap held tone={color.amber}>⌃</Keycap>
					<Keycap held tone={color.amber}>⌥</Keycap>
					<span style={{ marginLeft: 14 }}>{copy.byVoice[lang]}</span>
				</Keys>
			</Label>
			<Display size={104} style={{ marginTop: 30, color: color.amber }}>
				{copy.question[lang]}
			</Display>
		</div>
	</Stage>
);

// The menu row Picky points at, in plate points.
const row = { left: 294, top: 397, width: 322, height: 39 };

/** The answer lands where the click belongs. */
const Answer: FC<{ lang: Lang }> = ({ lang }) => (
	<Stage>
		<Plate
			src={sheet(lang)}
			width={950}
			height={800}
			radius={30}
			camera={{ x: 508, y: 452, zoom: 2.1 }}
			style={{
				left: 870,
				top: 140,
				boxShadow: "0 0 0 1px rgba(244,246,255,0.16), 0 70px 180px rgba(37,99,235,0.4), 0 30px 80px rgba(0,0,0,0.6)",
			}}
		>
			<div
				style={{
					position: "absolute",
					...row,
					borderRadius: 7,
					border: "2px solid #2F6BFF",
					boxSizing: "border-box",
					boxShadow: "0 0 0 4px rgba(47,107,255,0.18)",
				}}
			/>
			<div
				style={{
					position: "absolute",
					left: row.left,
					top: row.top - 28,
					width: 22,
					height: 22,
					borderRadius: 6,
					background: "#111318",
					color: "#fff",
					fontFamily: font,
					fontSize: 13,
					fontWeight: 700,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
				}}
			>
				1
			</div>
			<div
				style={{
					position: "absolute",
					left: row.left,
					top: row.top + row.height + 10,
					padding: "8px 13px",
					borderRadius: 10,
					background: "#111318",
					color: "#fff",
					fontFamily: font,
					fontSize: 14,
					fontWeight: 600,
					whiteSpace: "nowrap",
					boxShadow: "0 8px 22px rgba(0,0,0,0.3)",
				}}
			>
				{copy.note[lang]}
			</div>
			<Arrow x={566} y={414} />
			<Img src={layer(lang, "cursor-responding")} style={{ position: "absolute", left: 580, top: 424, width: 44, height: 44 }} />
		</Plate>
		<div style={{ position: "absolute", left: frame.margin, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
			<Label tone={color.sky}>{copy.answerLabel[lang]}</Label>
			<Display size={118} style={{ marginTop: 26 }}>
				{copy.answer[lang]}
			</Display>
		</div>
	</Stage>
);

/** The end card flips the palette: the room was dark, the brand is light. */
const End: FC<{ lang: Lang }> = ({ lang }) => (
	<AbsoluteFill
		style={{
			background: `linear-gradient(135deg, ${color.aqua[0]} 0%, ${color.aqua[1]} 48%, ${color.aqua[2]} 100%)`,
			alignItems: "center",
			justifyContent: "center",
		}}
	>
		<AbsoluteFill
			style={{ background: "radial-gradient(1100px 760px at 22% 12%, rgba(255,255,255,0.34), rgba(255,255,255,0) 64%)" }}
		/>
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
		<Display size={46} style={{ fontWeight: 600, letterSpacing: "-0.02em", marginTop: 34, color: "rgba(255,255,255,0.92)" }}>
			{copy.category[lang]}
		</Display>
		<div
			style={{
				marginTop: 64,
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
			}}
		>
			<span>picky.day</span>
			<span style={{ width: 2, height: 30, background: "rgba(37,99,235,0.25)" }} />
			<span style={{ fontWeight: 600 }}>{copy.download[lang]}</span>
		</div>
		<Grain opacity={0.05} />
	</AbsoluteFill>
);

const frames = [Ritual, Explain, Turn, Ask, Answer, End];
export const styleframeCount = frames.length;

export const Styleframes: FC<{ lang: Lang }> = ({ lang }) => {
	const Frame = frames[useCurrentFrame()] ?? End;
	return <Frame lang={lang} />;
};
