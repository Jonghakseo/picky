// Shared helpers for the blog pages (src/content/docs/blog/ and ko/blog/).

/** Whether a Starlight route id is the blog index or a post, in either language. */
export const isBlogId = (id: string) => /^(ko\/)?blog(\/|$)/.test(id);

/** Self-hosted Pretendard, copied from node_modules by src/integrations/picky-content.mjs. */
export const BLOG_FONT_STYLESHEET = "/fonts/pretendard/pretendardvariable-dynamic-subset.css";

/**
 * Rough reading time of an MDX body in minutes. Imports, tags, link targets,
 * and Markdown symbols are dropped first. Korean is counted in characters
 * (about 500 a minute), English in words (about 230 a minute).
 */
export function readingMinutes(body: string, lang: string): number {
	const text = body
		.replace(/^import .*$/gm, "")
		.replace(/<[^>]*>/g, " ")
		.replace(/\]\([^)]*\)/g, "]")
		.replace(/[#*|`>\-[\]{}]/g, " ");
	const count =
		lang === "ko"
			? (text.match(/[\p{L}\p{N}]/gu) ?? []).length / 500
			: (text.match(/\S+/g) ?? []).length / 230;
	return Math.max(1, Math.round(count));
}
