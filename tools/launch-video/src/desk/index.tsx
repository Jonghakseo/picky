import type { FC } from "react";
import {
	AbsoluteFill,
	Composition,
	cancelRender,
	continueRender,
	delayRender,
	registerRoot,
	staticFile,
	useCurrentFrame,
	useVideoConfig,
} from "remotion";
import type { Lang } from "../lib/design";
import {
	blue,
	center,
	HighFive,
	ink,
	Paper,
	Photo,
	Piece,
	pop,
	Rays,
	Ring,
	round,
	shadow,
	slide,
	Ticket,
	type Shot,
} from "./paper";
import { Folder, Note, Remind, Sort, Where } from "./Travel";
import { Monday } from "./Office";

// Dedicated entry: no dependency on the private VM footage and music of the original launch.
const handle = delayRender("Desk fonts");
Promise.all([
	new FontFace("Pret", `url(${staticFile("sans.woff2")})`, { weight: "100 900" }).load(),
	new FontFace("Round", `url(${staticFile("NanumSquareRoundEB.woff2")})`, { weight: "800" }).load(),
	new FontFace("Nunito", `url(${staticFile("Nunito.woff2")})`, { weight: "200 1000" }).load(),
])
	.then((faces) => {
		for (const f of faces) document.fonts.add(f);
		continueRender(handle);
	})
	.catch(cancelRender);

function Ending({ t, ko }: Shot) {
	const enter = slide(t, 0, 0.59);
	const words = pop(t, 0.52, 0.41);
	const slideIn = slide(t, 0.39, 0.58);
	return (
		<AbsoluteFill style={{ transform: `translateY(${113 * (1 - enter)}%) rotate(${(1 - enter) * 9}deg)` }}>
			<Paper />
			<Piece x={248 - (1 - slideIn) * 501} y={267} r={-12} s={0.43}>
				<Photo />
			</Piece>
			<Piece x={1666 + (1 - slideIn) * 515} y={268} r={9} s={0.5}>
				<Note ko={ko} />
			</Piece>
			<Piece x={297 - (1 - slideIn) * 519} y={848} r={9} s={0.58}>
				<Ticket />
			</Piece>
			<Piece x={1651 + (1 - slideIn) * 557} y={814} r={-10} s={0.84}>
				<Folder city="kyoto" open={1} />
			</Piece>
			<Piece
				x={960}
				y={211}
				s={words}
				style={{
					width: 375,
					height: 99,
					mask: "url(" + staticFile("logo.svg") + ") center / contain no-repeat",
					background: `linear-gradient(90deg,${ink} 75%,${blue} 75%)`,
				}}
			>
				{null}
			</Piece>
			<Piece x={960} y={435} s={words} style={{ fontWeight: 865, fontSize: ko ? 143 : 131, letterSpacing: "-.064em" }}>
				{ko ? "이제 Mac에선" : "Your Mac gets"}
			</Piece>
			<Piece x={960} y={604} s={pop(t, 0.8)} style={{ fontWeight: 865, fontSize: ko ? 143 : 139, letterSpacing: "-.065em" }}>
				<span style={{ color: blue, marginRight: ko ? 39 : 55 }}>{ko ? "이거" : "“this”"}</span>
				{ko ? "가 통해요." : "now."}
			</Piece>
			<Rays x={ko ? 1391 : 1411} y={358} t={t - 0.74} />
			<Ring
				t={t}
				start={1.34}
				cx={ko ? 684 : 790}
				cy={611}
				rx={ko ? 154 : 200}
				ry={94}
				duration={0.81}
				end={[ko ? 777 : 917, 697]}
				face={t > 3.19 && t < 3.62 ? "wink" : "happy"}
			/>
			<HighFive t={t - 2.17} x={698} y={847} />
			<HighFive t={t - 2.22} x={1217} y={847} />
			<Piece
				x={960}
				y={854}
				s={pop(t, 2.13)}
				style={{
					...center,
					background: ink,
					color: "white",
					fontFamily: round,
					fontSize: 52,
					fontWeight: 850,
					letterSpacing: "-.042em",
					padding: "18px 49px",
					borderRadius: 80,
					boxShadow: shadow,
					gap: 23,
				}}
			>
				picky.day{" "}
				<svg width="37" height="37" viewBox="0 0 48 48" stroke="white" strokeLinecap="round" strokeWidth="6" fill="none">
					<path d="M6 41 41 6M7 6H41V41" />
				</svg>
			</Piece>
		</AbsoluteFill>
	);
}

const Film: FC<{ lang: Lang }> = ({ lang }) => {
	const t = useCurrentFrame() / useVideoConfig().fps;
	const ko = lang === "ko";
	const cut = slide(t, 4.12, 0.75);
	const tilt = slide(t, 9.44, 0.77);
	return (
		<AbsoluteFill
			style={{
				background: "#faf9f4",
				overflow: "hidden",
				color: ink,
				fontFamily: "Pret",
				fontSynthesis: "none",
				fontWeight: 650,
				whiteSpace: "nowrap",
				WebkitFontSmoothing: "antialiased",
			}}
		>
			<Paper />
			{t < 4.9 && (
				<AbsoluteFill style={{ transform: `translateX(${-2200 * cut}px)` }}>
					<Where t={t} ko={ko} />
				</AbsoluteFill>
			)}
			{t >= 4.12 && t < 10.24 && (
				<AbsoluteFill style={{ transform: `translate(${2200 * (1 - cut)}px, ${-1370 * tilt}px) rotate(${-tilt * 8}deg)` }}>
					<Remind t={t - 4.5} ko={ko} />
				</AbsoluteFill>
			)}
			{t > 4.02 && t < 4.98 && (
				<Piece x={2750 - slide(t, 4.02, 0.96) * 3640} y={545} s={1.84} r={-12 + cut * 19}>
					<Ticket />
				</Piece>
			)}
			{t > 9.44 && t < 16.91 && (
				<AbsoluteFill style={{ transform: `translateY(${1280 * (1 - tilt)}px) rotate(${(1 - tilt) * 8}deg)` }}>
					<Sort t={t - 9.75} ko={ko} />
				</AbsoluteFill>
			)}
			{t >= 15.5 && t < 26.19 && <Monday t={t - 15.5} ko={ko} />}
			{t >= 25.5 && <Ending t={t - 25.5} ko={ko} />}
			<AbsoluteFill style={{ backgroundImage: `url(${staticFile("paper.png")})`, opacity: 0.058, mixBlendMode: "multiply" }} />
		</AbsoluteFill>
	);
};

const Root = () => (
	<>
		{(["ko", "en"] as const).flatMap((lang) =>
			[2, 30].map((fps) => {
				const id = `${fps === 2 ? "Proof" : "Desk"}-${lang}`;
				return (
					<Composition
						key={id}
						id={id}
						width={1920}
						height={1080}
						fps={fps}
						durationInFrames={30 * fps}
						component={Film}
						defaultProps={{ lang }}
					/>
				);
			}),
		)}
	</>
);
registerRoot(Root);
