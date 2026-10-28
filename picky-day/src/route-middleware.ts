// SEO adjustments to Starlight's <head>, applied per page.
//
// - Untranslated Korean pages: Starlight serves the English text at /ko/...
//   (a "fallback" page). Those duplicates get `noindex`, are left out of the
//   sitemap (see astro.config.mjs), and lose their hreflang pairs, so search
//   engines index each text once, at its English URL.
// - Every page gets an og:image in its own language: the hero screenshot, or
//   the landing screenshot named by `cover`.
// - Blog pages get Open Graph article tags, an RSS link, and a JSON-LD graph
//   (src/blog-seo.ts): BlogPosting, BreadcrumbList, and FAQPage for posts;
//   Blog and BreadcrumbList for the index.
// - Blog pages load the self-hosted Pretendard stylesheet (src/blog.ts).
// - Blog pages get a sidebar of their own (the index, then posts newest
//   first) instead of the docs navigation, and no docs prev/next links.
import { defineRouteMiddleware, type StarlightRouteData } from "@astrojs/starlight/route-data";
import { getCollection } from "astro:content";
import { BLOG_FONT_STYLESHEET, isBlogId, isBlogIndexId } from "./blog";
import { showBlogLinks } from "./blog-status.mjs";
import { feedUrl, indexGraph, localeTags, postGraph, postOpenGraph, SITE } from "./blog-seo";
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

	if (isBlogId(route.id)) await addBlogMetadata(route, context.url.pathname, image);
});

type Route = StarlightRouteData;

const jsonLd = (data: unknown) => ({ tag: "script" as const, attrs: { type: "application/ld+json" }, content: JSON.stringify(data) });
const meta = (attrs: Record<string, string>) => ({ tag: "meta" as const, attrs });

/** Replaces Starlight's tags with the same property or name. */
type MetaTag = { property?: string; name?: string; content: string };

function setMeta(route: Route, tags: MetaTag[]) {
	const keys = new Set(tags.map((tag) => tag.property ?? tag.name));
	route.head = route.head.filter((tag) => !(tag.tag === "meta" && keys.has(String(tag.attrs?.property ?? tag.attrs?.name))));
	route.head.push(...tags.map((tag) => meta(Object.fromEntries(Object.entries(tag).filter(([, v]) => v !== undefined)) as Record<string, string>)));
}

async function addBlogMetadata(route: Route, pathname: string, image: string) {
	const { title, description = "", publishedDate, author, coverAlt, mentions = [] } = route.entry.data;
	const url = new URL(pathname, SITE).href;
	setMeta(route, localeTags(route.lang));
	if (showBlogLinks(import.meta.env.DEV)) {
		route.head.push({
			tag: "link",
			attrs: { rel: "alternate", type: "application/rss+xml", title: route.lang === "ko" ? "Picky 블로그" : "Picky Blog", href: feedUrl(route.lang) },
		});
	}
	if (isBlogIndexId(route.id)) {
		setMeta(route, [{ property: "og:type", content: "website" }]);
		const prefix = route.lang === "ko" ? "ko/blog/" : "blog/";
		const posts = (await getCollection("docs", (e) => e.id.startsWith(prefix) && e.data.publishedDate !== undefined && !(import.meta.env.PROD && e.data.draft)))
			.sort((a, b) => b.data.publishedDate!.getTime() - a.data.publishedDate!.getTime())
			.map((e) => ({ url: `${SITE}/${e.id}/`, title: e.data.title, published: e.data.publishedDate! }));
		route.head.push(jsonLd(indexGraph(route.lang, description, posts)));
		return;
	}
	if (!publishedDate) return;
	const post = {
		lang: route.lang,
		url,
		title,
		description,
		published: publishedDate,
		modified: route.lastUpdated ?? publishedDate,
		authorId: author,
		image,
		imageAlt: coverAlt ?? title,
		mentions,
		body: route.entry.body ?? "",
	};
	setMeta(route, [{ property: "og:type", content: "article" }, ...postOpenGraph(post)]);
	route.head.push(jsonLd(postGraph(post)));
}
