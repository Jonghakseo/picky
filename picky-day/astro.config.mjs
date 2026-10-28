import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { existsSync, readFileSync } from "node:fs";
import cloudflareBuildOutput from "./src/integrations/cloudflare-build-output.mjs";
import pickyContent, { GUIDE_LEVELS } from "./src/integrations/picky-content.mjs";

/**
 * Whether a /ko/ URL has Korean content of its own. Other /ko/ URLs are
 * Starlight fallback pages (English text) and stay out of the sitemap; the
 * route middleware marks them noindex.
 */
function hasKoreanSource(pathname) {
	const rel = pathname.replace(/^\/ko\/?/, "").replace(/\/$/, "");
	if (rel === "") return existsSync(new URL("./src/pages/ko/index.astro", import.meta.url));
	const base = `./src/content/docs/ko/${rel}`;
	return [".md", ".mdx", "/index.md", "/index.mdx"].some((ext) => existsSync(new URL(base + ext, import.meta.url)));
}

/**
 * Whether the blog is published: its index has no `draft: true`. Until then
 * the sidebar leaves the group out, because production builds drop drafts and
 * Starlight would still draw an empty group. Drafts open by URL in `astro dev`.
 */
const blogPublished = !/^draft:\s*true\s*$/m.test(
	readFileSync(new URL("./src/content/docs/blog/index.mdx", import.meta.url), "utf8"),
);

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
			description: "Ask about your screen by voice or text, read answers beside the spot you need, and hand off longer work such as comparing documents.",
			logo: { src: "./public/images/logo.svg", alt: "Picky", replacesTitle: true },
			// Square app icon: search results crop favicons to a circle, and the
			// wide wordmark (logo.svg) turned into an unreadable smudge there.
			favicon: "/favicon-48.png",
			head: [
				{ tag: "link", attrs: { rel: "icon", href: "/favicon-192.png", type: "image/png", sizes: "192x192" } },
				{ tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
			],
			defaultLocale: "root",
			locales: {
				root: { label: "English", lang: "en" },
				ko: { label: "한국어", lang: "ko" },
			},
			routeMiddleware: "./src/route-middleware.ts",
			components: {
				// Adds the shared analytics script to every Starlight page.
				Head: "./src/components/Head.astro",
				// Blog pages only: article header and typography (src/styles/blog.css).
				// Other pages render Starlight's own components.
				PageTitle: "./src/components/starlight/PageTitle.astro",
				MarkdownContent: "./src/components/starlight/MarkdownContent.astro",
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
				...(blogPublished
					? [
							{
								label: "Blog",
								translations: { ko: "블로그" },
								collapsed: true,
								items: [{ autogenerate: { directory: "blog" } }],
							},
						]
					: []),
				{
					label: "About",
					translations: { ko: "정보" },
					items: [{ slug: "changelog" }, { slug: "privacy" }],
				},
			],
		}),
		// Replaces Starlight's built-in sitemap so untranslated /ko/ fallback pages
		// can be filtered out. Same i18n settings Starlight would use.
		sitemap({
			i18n: { defaultLocale: "root", locales: { root: "en", ko: "ko" } },
			filter: (page) => {
				const { pathname } = new URL(page);
				return !pathname.startsWith("/ko/") || hasKoreanSource(pathname);
			},
		}),
		// Must stay last: it packages the finished dist/ for `cf deploy`.
		cloudflareBuildOutput(),
	],
});
