// Whether the blog is published, shared by astro.config.mjs (sidebar) and
// src/components/Landing.astro (top and footer navigation).
//
// The blog counts as published once src/content/docs/blog/index.mdx no longer
// has `draft: true`. Until then production builds leave out every blog page,
// so links to it would 404; `astro dev` still serves drafts, so the links show
// there for review. Paths are resolved from the site root, where every build
// and dev command runs, because Astro bundles components away from src/.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const blogPublished = !/^draft:\s*true\s*$/m.test(
	readFileSync(join(process.cwd(), "src/content/docs/blog/index.mdx"), "utf8"),
);

/** Whether to link the blog from navigation: published, or any dev server. */
export function showBlogLinks(isDev) {
	return blogPublished || isDev;
}
