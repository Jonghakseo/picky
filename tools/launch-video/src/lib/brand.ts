// Colors and type from design/TOKENS.md and the approved Aqua-deep-2 wallpaper
// (tools/hub-guides/README.md). Pretendard is the family picky.day uses.
export const brand = {
	action: "#2563EB",
	wallpaper: ["#5699F3", "#3E7EEE", "#2563EB"],
	ink: "#FFFFFF",
	inkSoft: "rgba(255,255,255,0.72)",
	font: "Pretendard",
} as const;

export const stage = { width: 1920, height: 1080 } as const;

export type Lang = "ko" | "en";
export type Copy = Record<Lang, string>;
