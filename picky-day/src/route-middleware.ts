// SEO adjustments to Starlight's <head>, applied per page.
//
// - Untranslated Korean pages: Starlight serves the English text at /ko/...
//   (a "fallback" page). Those duplicates get `noindex`, are left out of the
//   sitemap (see astro.config.mjs), and lose their hreflang pairs, so search
//   engines index each text once, at its English URL.
// - Every page gets an og:image in its own language: the hero screenshot, or
//   the landing screenshot named by `cover`.
// - Blog posts (pages with a `publishedDate`) get `BlogPosting` JSON-LD.
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { getCollection } from "astro:content";
import { existsSync } from "node:fs";
import { join } from "node:path";

let translatedIds: Promise<Set<string>> | undefined;

/** Ids of English entries that have a Korean translation (`ko/<id>` exists). */
function koreanTranslations(): Promise<Set<string>> {
	translatedIds ??= getCollection("docs").then(
		(entries) => new Set(entries.filter((e) => e.id.startsWith("ko/")).map((e) => e.id.slice(3))),
	);
	return translatedIds;
}

export const onRequest = defineRouteMiddleware(async (context) => {
	const route = context.locals.starlightRoute;
	const isKorean = route.lang === "ko";
	const englishId = isKorean ? route.id.replace(/^ko\//, "") : route.id;
	const isNotFound = route.id === "404" || route.id === "ko/404";
	const translated = (await koreanTranslations()).has(englishId);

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

	const { publishedDate, title, description } = route.entry.data;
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
				author: { "@type": "Organization", name: "Picky", url: "https://picky.day/" },
				publisher: { "@type": "Organization", name: "Picky", url: "https://picky.day/" },
			}),
		});
	}
});
