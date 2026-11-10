// The film's own look. Ink for the stage, and the two colors Picky itself uses
// at the cursor: amber while it listens to you, blue when it answers.
export const color = {
	ink: "#05070E",
	inkRaised: "#0E1322",
	white: "#F4F6FF",
	dim: "rgba(244,246,255,0.56)",
	faint: "rgba(244,246,255,0.26)",
	line: "rgba(244,246,255,0.12)",
	amber: "#FDA31D",
	blue: "#2563EB",
	sky: "#6699FF",
	aqua: ["#5699F3", "#3E7EEE", "#2563EB"],
} as const;

export const frame = { width: 1920, height: 1080, margin: 120 } as const;
export const font = "Pretendard";

export type Lang = "ko" | "en";
export type Copy = Record<Lang, string>;
