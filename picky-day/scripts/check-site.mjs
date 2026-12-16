// Checks the built site (dist/) for problems that content edits tend to cause.
// Run after `astro build` (or `pnpm build`): `pnpm check`.
//
// Fails on:
// - internal links or images that point to a page/file that does not exist,
// - pages without a meta description, or with the site-wide default one,
// - sitemap URLs that are missing, marked noindex, or are /ko/ fallbacks,
// - hreflang links that point to a missing or noindex page,
// - noindex on any page other than an untranslated /ko/ fallback,
// - heading anchor labels that search snippets could quote (src/middleware.ts),
// - JSON-LD that does not parse, and blog pages whose metadata misses what
//   src/blog-seo.ts promises (see README "Writing a blog post").
//
// Warns, without failing, when a blog title or description is longer or
// shorter than search results show well.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const SITE = "https://picky.day";
const DEFAULT_DESCRIPTION = "Ask about your screen by voice or text, read answers beside the spot you need, and hand off longer work such as comparing documents.";
// Pages that may keep the site description: the landing page and 404.
const DEFAULT_DESCRIPTION_ALLOWED = new Set(["/", "/404.html"]);

if (!existsSync(dist)) {
	console.error("dist/ not found. Run `pnpm exec astro build` first.");
	process.exit(1);
}

function htmlFiles(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (name === "_astro" || name === "pagefind" || name === "guides-media") return [];
		return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith(".html") ? [path] : [];
	});
}

/** URL path of a built file: dist/a/b/index.html -> /a/b/ */
const urlOf = (file) => `/${relative(dist, file)}`.replace(/index\.html$/, "");

/** Whether a site path resolves to a built file, as Cloudflare would serve it. */
function resolves(path) {
	const clean = decodeURIComponent(path.split(/[?#]/)[0]);
	const target = join(dist, clean);
	if (clean.endsWith("/")) return existsSync(join(target, "index.html"));
	return existsSync(target) || existsSync(`${target}.html`) || existsSync(join(target, "index.html"));
}

const redirects = readFileSync(join(dist, "_redirects"), "utf8")
	.split("\n")
	.filter((line) => line.trim() && !line.startsWith("#"))
	.map((line) => line.trim().split(/\s+/)[0]);

const pages = new Map();
for (const file of htmlFiles(dist)) {
	const html = readFileSync(file, "utf8");
	pages.set(urlOf(file), {
		html,
		noindex: /<meta name="robots" content="[^"]*noindex/.test(html),
	});
}

const problems = [];
const report = (page, message) => problems.push(`${page}: ${message}`);

for (const [url, page] of pages) {
	const { html } = page;
	const main = html.includes("<main") ? html.slice(html.indexOf("<main")) : html;

	for (const [, attr, value] of main.matchAll(/\s(href|src)="(\/[^"]*)"/g)) {
		if (value.startsWith("//") || value.startsWith("/_astro/") || value.startsWith("/pagefind/")) continue;
		if (redirects.includes(value.split(/[?#]/)[0])) continue;
		if (!resolves(value)) report(url, `broken ${attr} ${value}`);
	}

	// These files load on demand, so the ordinary src/href walk cannot catch a missing
	// translation or a broken player after replacing the home page film.
	if (url === "/" || url === "/ko/") {
		const lang = url === "/ko/" ? "ko" : "en";
		const ids = Array.from(html.matchAll(/\sdata-film="([^"]+)"/g), (match) => match[1]);
		for (const expected of ["main", "a", "b", "c", "d"]) {
			if (!ids.includes(expected)) report(url, `missing film button ${expected}`);
		}
		for (const id of ids) {
			const base = `/film/${id === "main" ? "film" : `feature-${id}`}-${lang}`;
			for (const ext of ["mp4", "vtt", id === "main" ? "jpg" : "webp"]) {
				if (!resolves(`${base}.${ext}`)) report(url, `missing ${base}.${ext}`);
			}
		}
	}

	const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
	if (url !== "/404.html" && !description) report(url, "missing meta description");
	if (description === DEFAULT_DESCRIPTION && !DEFAULT_DESCRIPTION_ALLOWED.has(url) && !page.noindex) {
		report(url, "uses the site-wide default description; add `description` to its frontmatter");
	}

	for (const [, anchor] of html.matchAll(/<a class="sl-anchor-link"[^>]*>(.*?)<\/a>/gs)) {
		if (!anchor.includes("data-nosnippet")) report(url, "heading anchor label without data-nosnippet (see src/middleware.ts)");
	}

	for (const [, lang, href] of html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)) {
		const path = href.replace(SITE, "");
		if (!pages.has(path)) report(url, `hreflang ${lang} points to missing ${path}`);
		else if (pages.get(path).noindex) report(url, `hreflang ${lang} points to noindex ${path}`);
	}

	if (page.noindex && !url.startsWith("/ko/") && url !== "/404.html") report(url, "unexpected noindex on a non-fallback page");
}

// ---------- Structured data and blog metadata ----------
const warnings = [];
const metaContent = (html, key) =>
	html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1]?.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
const decode = (text) => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const graphOf = (url, html) => {
	const nodes = [];
	for (const [, json] of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) {
		try {
			const data = JSON.parse(json);
			nodes.push(...(data["@graph"] ?? [data]));
		} catch (error) {
			report(url, `JSON-LD does not parse: ${error.message}`);
		}
	}
	return nodes;
};
const BLOG_POST = /^\/(ko\/)?blog\/[^/]+\/$/;
const BLOG_INDEX = /^\/(ko\/)?blog\/$/;
for (const [url, page] of pages) {
	const nodes = graphOf(url, page.html);
	if (!BLOG_POST.test(url) && !BLOG_INDEX.test(url)) continue;
	const ko = url.startsWith("/ko/");
	const has = (type) => nodes.find((node) => node["@type"] === type);
	if (metaContent(page.html, "og:locale") !== (ko ? "ko_KR" : "en_US")) report(url, "og:locale is not ko_KR/en_US");
	if (!has("BreadcrumbList")) report(url, "missing BreadcrumbList JSON-LD");
	const feed = ko ? "/ko/blog/rss.xml" : "/blog/rss.xml";
	if (!page.html.includes(`href="https://picky.day${feed}"`) || !existsSync(join(dist, feed))) report(url, `missing RSS link or ${feed}`);
	if (BLOG_INDEX.test(url)) {
		const blog = has("Blog");
		const listed = [...page.html.matchAll(/class="post-card[^"]*"/g)].length;
		if (!blog) report(url, "missing Blog JSON-LD");
		else if ((blog.blogPost ?? []).length !== listed) report(url, `Blog JSON-LD lists ${(blog.blogPost ?? []).length} posts, page shows ${listed}`);
		if (metaContent(page.html, "og:type") !== "website") report(url, "og:type is not website");
		continue;
	}
	const post = has("BlogPosting");
	if (!post) {
		report(url, "missing BlogPosting JSON-LD");
		continue;
	}
	for (const key of ["headline", "description", "datePublished", "dateModified", "author", "publisher", "image"]) {
		if (!post[key]) report(url, `BlogPosting misses ${key}`);
	}
	if ((post.headline ?? "").length > 110) report(url, "BlogPosting headline is over 110 characters");
	if (metaContent(page.html, "og:type") !== "article") report(url, "og:type is not article");
	for (const key of ["article:published_time", "article:modified_time", "og:image:alt"]) {
		if (!metaContent(page.html, key)) report(url, `missing ${key}`);
	}
	if (metaContent(page.html, "og:image:alt") === post.headline) report(url, "og:image:alt repeats the title; add coverAlt to the frontmatter");
	const faqHeading = /<h2 id="(자주-묻는-질문|frequently-asked-questions)"/.test(page.html);
	const faq = has("FAQPage");
	if (faqHeading && !faq) report(url, "FAQ section without FAQPage JSON-LD");
	if (faq) {
		const visible = faq.mainEntity.filter((q) => page.html.includes(`>${q.name.replace(/&/g, "&amp;")}<`)).length;
		if (visible !== faq.mainEntity.length) report(url, "FAQPage question that is not a visible heading");
	}
	const feedXml = existsSync(join(dist, feed)) ? readFileSync(join(dist, feed), "utf8") : "";
	if (!feedXml.includes(`<link>https://picky.day${url}</link>`)) report(url, `not listed in ${feed}`);
	// Lengths that search results show without cutting off.
	const title = decode(page.html.match(/<title>([^<]*)<\/title>/)?.[1] ?? "").replace(/ \| Picky$/, "");
	const description = metaContent(page.html, "description") ?? "";
	const [titleMax, descMin, descMax] = ko ? [40, 50, 120] : [65, 70, 160];
	if (title.length > titleMax) warnings.push(`${url}: title is ${title.length} characters (aim for ${titleMax} or fewer)`);
	if (description.length < descMin || description.length > descMax)
		warnings.push(`${url}: description is ${description.length} characters (aim for ${descMin}-${descMax})`);
}

const sitemap = readFileSync(join(dist, "sitemap-0.xml"), "utf8");
const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(SITE, ""));
for (const path of sitemapUrls) {
	if (!pages.has(path)) report("sitemap", `lists missing page ${path}`);
	else if (pages.get(path).noindex) report("sitemap", `lists noindex page ${path}`);
}
const indexable = [...pages].filter(([url, p]) => !p.noindex && url !== "/404.html").map(([url]) => url);
for (const url of indexable) if (!sitemapUrls.includes(url)) report("sitemap", `misses indexable page ${url}`);

const robots = readFileSync(join(dist, "robots.txt"), "utf8");
if (!robots.includes(`Sitemap: ${SITE}/sitemap-index.xml`)) report("robots.txt", "missing Sitemap line");

for (const warning of warnings) console.warn(`warning: ${warning}`);
console.log(`pages ${pages.size}, sitemap ${sitemapUrls.length}, noindex ${[...pages.values()].filter((p) => p.noindex).length}`);
if (problems.length) {
	console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `- ${p}`).join("\n")}`);
	process.exit(1);
}
console.log("site check passed");
