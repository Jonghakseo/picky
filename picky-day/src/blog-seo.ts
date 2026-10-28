// Search and sharing metadata for blog pages: Open Graph article tags and the
// JSON-LD graph. src/route-middleware.ts adds them to each page's <head>;
// scripts/check-site.mjs checks the result. Every value comes from the page's
// frontmatter and body, so a post only fills in frontmatter (see README
// "Writing a blog post" and .agents/skills/picky-blog/SKILL.md).

import { author } from "./blog";

export const SITE = "https://picky.day";
/** Node ids shared with the landing page's JSON-LD (src/components/Landing.astro). */
export const ORGANIZATION_ID = `${SITE}/#organization`;
export const SOFTWARE_ID = `${SITE}/#software`;
export const WEBSITE_ID = `${SITE}/#website`;

const ogLocale = (lang: string) => (lang === "ko" ? "ko_KR" : "en_US");
const prefix = (lang: string) => (lang === "ko" ? "/ko" : "");
export const blogUrl = (lang: string) => `${SITE}${prefix(lang)}/blog/`;
export const feedUrl = (lang: string) => `${SITE}${prefix(lang)}/blog/rss.xml`;

/** A date-only frontmatter value as the start of that day in Seoul. */
export const isoDate = (date: Date) => `${date.toISOString().slice(0, 10)}T00:00:00+09:00`;

export interface Mention {
	name: string;
	url: string;
}

export interface PostMeta {
	lang: string;
	url: string;
	title: string;
	description: string;
	published: Date;
	modified: Date;
	authorId?: Parameters<typeof author>[0];
	image: string;
	imageAlt: string;
	mentions: Mention[];
	body: string;
}

/** Plain text of a Markdown fragment: links keep their text, emphasis and code marks go. */
function plain(markdown: string) {
	return markdown
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[*_`]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Question and answer pairs from the post's FAQ section: the `###` headings
 * under `## 자주 묻는 질문` or `## Frequently asked questions`, each answered by
 * the paragraphs below it. They mirror the visible text, as FAQPage requires.
 */
export function faqFromBody(body: string): { question: string; answer: string }[] {
	const section = body.split(/^## /m).find((part) => /^(자주 묻는 질문|Frequently asked questions)\s*$/m.test(part.split("\n")[0]));
	if (!section) return [];
	return section
		.split(/^### /m)
		.slice(1)
		.map((block) => {
			const [question, ...rest] = block.split("\n");
			return { question: plain(question), answer: plain(rest.join("\n")) };
		})
		.filter((pair) => pair.question && pair.answer);
}

/** Open Graph article tags, beyond what Starlight already writes. */
export function postOpenGraph(post: PostMeta) {
	const writer = author(post.authorId, post.lang);
	return [
		{ property: "og:image:alt", content: post.imageAlt },
		{ property: "article:published_time", content: isoDate(post.published) },
		{ property: "article:modified_time", content: isoDate(post.modified) },
		{ property: "article:section", content: post.lang === "ko" ? "블로그" : "Blog" },
		...(writer ? [{ property: "article:author", content: writer.name }] : []),
		{ name: "twitter:image:alt", content: post.imageAlt },
	];
}

export function localeTags(lang: string) {
	return [
		{ property: "og:locale", content: ogLocale(lang) },
		{ property: "og:locale:alternate", content: ogLocale(lang === "ko" ? "en" : "ko") },
	];
}

function breadcrumb(lang: string, items: { name: string; url: string }[]) {
	return {
		"@type": "BreadcrumbList",
		itemListElement: [{ name: "Picky", url: `${SITE}${prefix(lang)}/` }, ...items].map((item, index) => ({
			"@type": "ListItem",
			position: index + 1,
			name: item.name,
			item: item.url,
		})),
	};
}

const organization = {
	"@type": "Organization",
	"@id": ORGANIZATION_ID,
	name: "Picky",
	url: `${SITE}/`,
	logo: { "@type": "ImageObject", url: `${SITE}/favicon-192.png`, width: 192, height: 192 },
};

/** BlogPosting, BreadcrumbList, and (when the post has an FAQ) FAQPage. */
export function postGraph(post: PostMeta) {
	const writer = author(post.authorId, post.lang);
	const blogName = post.lang === "ko" ? "블로그" : "Blog";
	const faq = faqFromBody(post.body);
	const graph: Record<string, unknown>[] = [
		{
			"@type": "BlogPosting",
			"@id": `${post.url}#article`,
			headline: post.title,
			description: post.description,
			inLanguage: post.lang,
			datePublished: isoDate(post.published),
			dateModified: isoDate(post.modified),
			mainEntityOfPage: { "@type": "WebPage", "@id": post.url },
			url: post.url,
			image: { "@type": "ImageObject", url: post.image, width: 1920, height: 1200, caption: post.imageAlt },
			author: writer
				? { "@type": "Person", name: writer.name, jobTitle: writer.role, worksFor: { "@id": ORGANIZATION_ID } }
				: { "@id": ORGANIZATION_ID },
			publisher: { "@id": ORGANIZATION_ID },
			isPartOf: { "@type": "Blog", "@id": `${blogUrl(post.lang)}#blog`, name: `Picky ${blogName}`, url: blogUrl(post.lang) },
			about: { "@type": "SoftwareApplication", "@id": SOFTWARE_ID, name: "Picky" },
			...(post.mentions.length > 0 && {
				mentions: post.mentions.map((m) => ({ "@type": "SoftwareApplication", name: m.name, url: m.url })),
			}),
		},
		organization,
		breadcrumb(post.lang, [
			{ name: blogName, url: blogUrl(post.lang) },
			{ name: post.title, url: post.url },
		]),
	];
	if (faq.length > 0) {
		graph.push({
			"@type": "FAQPage",
			"@id": `${post.url}#faq`,
			isPartOf: { "@id": `${post.url}#article` },
			mainEntity: faq.map((pair) => ({
				"@type": "Question",
				name: pair.question,
				acceptedAnswer: { "@type": "Answer", text: pair.answer },
			})),
		});
	}
	return { "@context": "https://schema.org", "@graph": graph };
}

/** Blog (with its posts) and BreadcrumbList for the post index. */
export function indexGraph(lang: string, description: string, posts: { url: string; title: string; published: Date }[]) {
	const blogName = lang === "ko" ? "블로그" : "Blog";
	return {
		"@context": "https://schema.org",
		"@graph": [
			{
				"@type": "Blog",
				"@id": `${blogUrl(lang)}#blog`,
				name: `Picky ${blogName}`,
				description,
				url: blogUrl(lang),
				inLanguage: lang,
				publisher: { "@id": ORGANIZATION_ID },
				blogPost: posts.map((post) => ({
					"@type": "BlogPosting",
					"@id": `${post.url}#article`,
					headline: post.title,
					url: post.url,
					datePublished: isoDate(post.published),
				})),
			},
			organization,
			breadcrumb(lang, [{ name: blogName, url: blogUrl(lang) }]),
		],
	};
}
