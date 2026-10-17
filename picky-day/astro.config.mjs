import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import cloudflareBuildOutput from "./src/integrations/cloudflare-build-output.mjs";
import pickyContent, { GUIDE_LEVELS } from "./src/integrations/picky-content.mjs";

const guideGroups = Object.entries(GUIDE_LEVELS).map(([level, label]) => ({
	label: label.en,
	translations: { ko: label.ko },
	collapsed: true,
	items: [{ autogenerate: { directory: `guides/${level}` } }],
}));

// Static site. `/` is the hand-built landing page (src/pages/index.astro);
// everything else uses Starlight's layout so docs, guides, the changelog, and
// the privacy notice share navigation, search, and the ko/en switcher.
export default defineConfig({
	site: "https://picky.day",
	trailingSlash: "ignore",
	integrations: [
		// Runs before Starlight reads content: splits docs/user-manual.md into
		// pages and copies Hub guide media. Generated files are git-ignored.
		pickyContent(),
		starlight({
			title: "Picky",
			description: "A macOS client for local Pi sessions, right beside your cursor.",
			logo: { src: "./public/images/logo.svg", alt: "Picky", replacesTitle: true },
			favicon: "/images/logo.svg",
			defaultLocale: "root",
			locales: {
				root: { label: "English", lang: "en" },
				ko: { label: "한국어", lang: "ko" },
			},
			components: {
				// Adds the shared analytics script to every Starlight page.
				Head: "./src/components/Head.astro",
			},
			customCss: ["./src/styles/starlight.css"],
			sidebar: [
				{
					label: "Start",
					translations: { ko: "시작하기" },
					items: [{ slug: "download" }, { slug: "docs/getting-started" }],
				},
				{
					label: "Guides",
					translations: { ko: "가이드" },
					items: [{ slug: "guides" }, ...guideGroups],
				},
				{
					label: "User manual",
					translations: { ko: "사용 설명서" },
					collapsed: true,
					items: [{ autogenerate: { directory: "docs/manual" } }],
				},
				{
					label: "About",
					translations: { ko: "정보" },
					items: [{ slug: "changelog" }, { slug: "privacy" }],
				},
			],
		}),
		// Must stay last: it packages the finished dist/ for `cf deploy`.
		cloudflareBuildOutput(),
	],
});
