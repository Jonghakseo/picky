import type { FC } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { Backdrop } from "../components/Backdrop";
import { Caption } from "../components/Caption";
import { Pointer } from "../components/Pointer";
import { Screen } from "../components/Screen";
import { brand, type Copy, type Lang } from "../lib/brand";
import { beats, ease, tween } from "../lib/motion";

// A ten-second look test, not part of the launch film: three real shots of a
// first launch in the VM, joined by a camera, a drawn pointer and captions.
// 120 BPM, so a beat is half a second and every cue below sits on one.
const beat = beats(120);
const shots = "shots/sample";

const copy = {
	open: { ko: "설치하고 처음 켜면", en: "Open it for the first time" },
	connect: { ko: "쓰던 AI 계정을 연결하세요", en: "Connect the AI account you already use" },
	// Approved headline, design/UX_WRITING.md.
	headline1: { ko: "캡처해서 붙여넣지 마세요.", en: "Skip the screenshot." },
	headline2: { ko: "그냥 물어보세요.", en: "Just ask." },
} satisfies Record<string, Copy>;

export const sampleSeconds = beat(20);

export const Sample: FC<{ lang: Lang }> = ({ lang }) => {
	const frame = useCurrentFrame();
	const { fps } = useVideoConfig();
	const seconds = frame / fps;

	const click = beat(5);
	const recede = tween(seconds, beat(11.5), beat(13), 0, 1, ease.inOut);

	return (
		<AbsoluteFill style={{ backgroundColor: brand.action }}>
			<Backdrop seconds={seconds} />
			<AbsoluteFill
				style={{
					opacity: tween(seconds, 0, 0.5, 0, 1) * (1 - 0.35 * recede),
					filter: `blur(${tween(seconds, 0, 0.6, 14, 0) + 3 * recede}px)`,
				}}
			>
				<Screen
					seconds={seconds}
					shots={[
						{ at: 0, src: `${shots}/00-desktop.png` },
						{ at: beat(2), src: `${shots}/01-launch.png` },
						{ at: click + 0.08, src: `${shots}/02-allowed.png` },
					]}
					camera={[
						{ at: 0, value: { x: 960, y: 500, zoom: 0.74 } },
						{ at: beat(2), value: { x: 960, y: 540, zoom: 0.82 }, easing: ease.out },
						{ at: beat(4.6), value: { x: 985, y: 345, zoom: 2.05 } },
						{ at: click, value: { x: 990, y: 350, zoom: 2.1 } },
						{ at: beat(7.6), value: { x: 960, y: 500, zoom: 1.22 } },
						{ at: beat(11), value: { x: 1010, y: 525, zoom: 1.5 } },
						{ at: beat(13.2), value: { x: 960, y: -70, zoom: 0.56 } },
						{ at: sampleSeconds, value: { x: 960, y: -62, zoom: 0.575 }, easing: ease.out },
					]}
				>
					<Pointer
						seconds={seconds}
						path={[
							{ at: beat(2.2), value: { x: 1420, y: 700 } },
							{ at: beat(4.7), value: { x: 1030, y: 429 } },
							{ at: beat(8), value: { x: 1030, y: 429 } },
							{ at: beat(10.6), value: { x: 1186, y: 568 } },
						]}
						clicks={[click]}
					/>
				</Screen>
			</AbsoluteFill>

			<AbsoluteFill
				style={{
					background: "linear-gradient(to top, rgba(6,14,48,0.62), rgba(6,14,48,0) 32%)",
					opacity: tween(seconds, beat(2), beat(3), 0, 1) * (1 - recede),
				}}
			/>
			<AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 84 }}>
				<Caption seconds={seconds} text={copy.open[lang]} from={beat(2.5)} to={click + 0.1} />
			</AbsoluteFill>
			<AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 84 }}>
				<Caption seconds={seconds} text={copy.connect[lang]} from={beat(7)} to={beat(11.5)} />
			</AbsoluteFill>

			<AbsoluteFill style={{ alignItems: "center", paddingTop: 150 }}>
				<Caption
					seconds={seconds}
					text={copy.headline1[lang]}
					from={beat(13)}
					to={sampleSeconds + 1}
					size={92}
					weight={800}
					stagger={0.09}
				/>
				<Caption
					seconds={seconds}
					text={copy.headline2[lang]}
					from={beat(15)}
					to={sampleSeconds + 1}
					size={92}
					weight={800}
					stagger={0.09}
				/>
				<Caption
					seconds={seconds}
					text="picky.day"
					from={beat(17)}
					to={sampleSeconds + 1}
					size={34}
					weight={600}
					style={{ color: brand.inkSoft, marginTop: 28, letterSpacing: "0" }}
				/>
			</AbsoluteFill>
		</AbsoluteFill>
	);
};
