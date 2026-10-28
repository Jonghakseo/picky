// RSS 2.0 feeds of the blog, one per language: /blog/rss.xml and
// /ko/blog/rss.xml (src/pages/{,ko/}blog/[feed].xml.ts). Built only while the
// blog is published or in `astro dev` (src/blog-status.mjs), like the nav links.
import { getCollection } from "astro:content";
import { showBlogLinks } from "./blog-status.mjs";
import { author } from "./blog";
import { blogUrl, feedUrl, SITE } from "./blog-seo";

export const feedPaths = () => (showBlogLinks(import.meta.env.DEV) ? [{ params: { feed: "rss" } }] : []);

const escape = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function feedResponse(lang: "en" | "ko") {
	const prefix = lang === "ko" ? "ko/blog/" : "blog/";
	const index = (await getCollection("docs", (e) => e.id === prefix.slice(0, -1)))[0];
	const posts = (
		await getCollection("docs", (e) => e.id.startsWith(prefix) && e.data.publishedDate !== undefined && !(import.meta.env.PROD && e.data.draft))
	).sort((a, b) => b.data.publishedDate!.getTime() - a.data.publishedDate!.getTime());
	const items = posts.map((post) => {
		const url = `${SITE}/${post.id}/`;
		const writer = author(post.data.author, lang);
		return [
			"<item>",
			`<title>${escape(post.data.title)}</title>`,
			`<link>${url}</link>`,
			`<guid isPermaLink="true">${url}</guid>`,
			`<description>${escape(post.data.description ?? "")}</description>`,
			`<pubDate>${post.data.publishedDate!.toUTCString()}</pubDate>`,
			writer ? `<dc:creator>${escape(writer.name)}</dc:creator>` : "",
			"</item>",
		].join("");
	});
	const xml = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
		"<channel>",
		`<title>${lang === "ko" ? "Picky 블로그" : "Picky Blog"}</title>`,
		`<link>${blogUrl(lang)}</link>`,
		`<description>${escape(index?.data.description ?? "")}</description>`,
		`<language>${lang === "ko" ? "ko-KR" : "en-US"}</language>`,
		`<atom:link href="${feedUrl(lang)}" rel="self" type="application/rss+xml"/>`,
		...items,
		"</channel>",
		"</rss>",
	].join("\n");
	return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
}
