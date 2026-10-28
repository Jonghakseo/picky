// Checks the built site (dist/) for problems that content edits tend to cause.
// Run after `astro build` (or `pnpm build`): `pnpm check`.
//
// Fails on:
// - internal links or images that point to a page/file that does not exist,
// - pages without a meta description, or with the site-wide default one,
// - sitemap URLs that are missing, marked noindex, or are /ko/ fallbacks,
// - hreflang links that point to a missing or noindex page,
// - noindex on any page other than an untranslated /ko/ fallback,
// - heading anchor labels that search snippets could quote (src/middleware.ts).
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

console.log(`pages ${pages.size}, sitemap ${sitemapUrls.length}, noindex ${[...pages.values()].filter((p) => p.noindex).length}`);
if (problems.length) {
	console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `- ${p}`).join("\n")}`);
	process.exit(1);
}
console.log("site check passed");
