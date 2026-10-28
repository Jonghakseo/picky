// Shared helpers for the blog pages (src/content/docs/blog/ and ko/blog/).

/** Whether a Starlight route id is the blog index or a post, in either language. */
export const isBlogId = (id: string) => /^(ko\/)?blog(\/|$)/.test(id);

/** Whether a Starlight route id is the blog index, in either language. */
export const isBlogIndexId = (id: string) => /^(ko\/)?blog$/.test(id);

/** Self-hosted Pretendard, copied from node_modules by src/integrations/picky-content.mjs. */
export const BLOG_FONT_STYLESHEET = "/fonts/pretendard/pretendardvariable-dynamic-subset.css";

/**
 * Who writes the posts, named by the `author` frontmatter field. The persona,
 * voice, and claim rules live in .agents/skills/picky-blog/SKILL.md; keep the
 * two in step. The role names the Picky team, so readers know who is writing.
 */
export const AUTHORS = {
	hyodol: {
		ko: {
			name: "효돌",
			role: "Picky 팀 블로그 에디터",
			bio: "온라인 마케팅 에디터로 일하며 구글 시트, 광고 관리자, GA4를 매일 오가요. 새로 나온 IT 제품은 직접 써 보고 비교하는 편이에요. Picky 팀에서 블로그를 맡고 있어요.",
		},
		en: {
			name: "Hyodol",
			role: "Blog editor on the Picky team",
			bio: "I work as an online marketing editor, which means Google Sheets, ad managers, and GA4 every day. I like trying new tech products myself and comparing them. On the Picky team I write this blog.",
		},
	},
} as const;

export type AuthorId = keyof typeof AUTHORS;

export function author(id: AuthorId | undefined, lang: string) {
	return id ? AUTHORS[id][lang === "ko" ? "ko" : "en"] : undefined;
}

/** The post's cover screenshot as WebP, in the page's language (see `cover`). */
export function coverImage(cover: string | undefined, lang: string) {
	return `/images/${lang === "ko" ? "ko/" : ""}${(cover ?? "01-hero.jpg").replace(/\.jpg$/, ".webp")}`;
}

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
