// SEO adjustments to Starlight's <head>, applied per page.
//
// - Untranslated Korean pages: Starlight serves the English text at /ko/...
//   (a "fallback" page). Those duplicates get `noindex`, are left out of the
//   sitemap (see astro.config.mjs), and lose their hreflang pairs, so search
//   engines index each text once, at its English URL.
// - Every page gets an og:image in its own language: the hero screenshot, or
//   the landing screenshot named by `cover`.
// - Blog posts (pages with a `publishedDate`) get `BlogPosting` JSON-LD.
// - Blog pages load the self-hosted Pretendard stylesheet (src/blog.ts).
// - Blog pages get a sidebar of their own (the index, then posts newest
//   first) instead of the docs navigation, and no docs prev/next links.
import { defineRouteMiddleware, type StarlightRouteData } from "@astrojs/starlight/route-data";
import { getCollection } from "astro:content";
import { BLOG_FONT_STYLESHEET, author as blogAuthor, isBlogId } from "./blog";
import { existsSync } from "node:fs";
import { join } from "node:path";

type SidebarEntry = StarlightRouteData["sidebar"][number];

let translatedIds: Promise<Set<string>> | undefined;

/** Ids of English entries that have a Korean translation (`ko/<id>` exists). */
function koreanTranslations(): Promise<Set<string>> {
	translatedIds ??= getCollection("docs").then(
		(entries) => new Set(entries.filter((e) => e.id.startsWith("ko/")).map((e) => e.id.slice(3))),
	);
	return translatedIds;
}

/** The blog index and its posts in one language, as sidebar links. */
async function blogSidebar(lang: string | undefined, currentId: string): Promise<SidebarEntry[]> {
	const prefix = lang === "ko" ? "ko/blog" : "blog";
	const pages = await getCollection(
		"docs",
		(entry) =>
			(entry.id === prefix || entry.id.startsWith(`${prefix}/`)) && !(import.meta.env.PROD && entry.data.draft),
	);
	const index = pages.filter((page) => page.id === prefix);
	const posts = pages
		.filter((page) => page.data.publishedDate)
		.sort((a, b) => b.data.publishedDate!.getTime() - a.data.publishedDate!.getTime());
	return [...index, ...posts].map((page) => ({
		type: "link",
		label: page.data.sidebar.label ?? page.data.title,
		href: `/${page.id}/`,
		isCurrent: page.id === currentId,
		badge: undefined,
		attrs: {},
	}));
}

export const onRequest = defineRouteMiddleware(async (context) => {
	const route = context.locals.starlightRoute;
	const isKorean = route.lang === "ko";
	const englishId = isKorean ? route.id.replace(/^ko\//, "") : route.id;
	const isNotFound = route.id === "404" || route.id === "ko/404";
	const translated = (await koreanTranslations()).has(englishId);

	if (englishId === "blog" || englishId.startsWith("blog/")) {
		route.sidebar = await blogSidebar(route.lang, route.id);
		route.pagination = { prev: undefined, next: undefined };
	}

	if (route.isFallback) {
		route.head.push({ tag: "meta", attrs: { name: "robots", content: "noindex, follow" } });
	}
	// 404 has no URL of its own to pair, and untranslated pages have no partner.
	if (route.isFallback || !translated || isNotFound) {
		route.head = route.head.filter((tag) => !(tag.tag === "link" && tag.attrs?.rel === "alternate" && tag.attrs.hreflang));
	}

	const cover = route.entry.data.cover ?? "01-hero.jpg";
	const coverPath = join(process.cwd(), "public/images", isKorean ? "ko" : "", cover);
	if (!existsSync(coverPath)) throw new Error(`${route.id}: cover ${cover} is not in ${coverPath}`);
	const image = `https://picky.day/images/${isKorean ? "ko/" : ""}${cover}`;
	route.head.push(
		{ tag: "meta", attrs: { property: "og:image", content: image } },
		{ tag: "meta", attrs: { property: "og:image:width", content: "1920" } },
		{ tag: "meta", attrs: { property: "og:image:height", content: "1200" } },
	);

	if (isBlogId(route.id)) {
		route.head.push({ tag: "link", attrs: { rel: "stylesheet", href: BLOG_FONT_STYLESHEET } });
	}

	const { publishedDate, title, description, author } = route.entry.data;
	const writer = blogAuthor(author, route.lang);
	if (publishedDate) {
		const url = new URL(context.url.pathname, "https://picky.day").href;
		const lastUpdated = route.lastUpdated ?? publishedDate;
		route.head.push({
			tag: "script",
			attrs: { type: "application/ld+json" },
			content: JSON.stringify({
				"@context": "https://schema.org",
				"@type": "BlogPosting",
				headline: title,
				description,
				inLanguage: route.lang,
				datePublished: publishedDate.toISOString().slice(0, 10),
				dateModified: lastUpdated.toISOString().slice(0, 10),
				image: image,
				mainEntityOfPage: url,
				author: writer
					? { "@type": "Person", name: writer.name, jobTitle: writer.role, worksFor: { "@type": "Organization", name: "Picky" } }
					: { "@type": "Organization", name: "Picky", url: "https://picky.day/" },
				publisher: { "@type": "Organization", name: "Picky", url: "https://picky.day/" },
			}),
		});
	}
});
