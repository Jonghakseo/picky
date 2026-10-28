import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { AUTHORS } from "./blog";

export const collections = {
	docs: defineCollection({
		loader: docsLoader(),
		schema: docsSchema({
			extend: z.object({
				// Changelog entries (src/content/docs/changelog/<version>.md).
				releaseDate: z.coerce.date().optional(),
				// Blog posts (src/content/docs/blog/<slug>.md and ko/blog/<slug>.md).
				publishedDate: z.coerce.date().optional(),
				// Who wrote the post, a key of AUTHORS in src/blog.ts.
				author: z.enum(Object.keys(AUTHORS) as [keyof typeof AUTHORS]).optional(),
				// Landing screenshot used as the page's og:image, such as "03-annotate.jpg"
				// (taken from public/images/ or public/images/ko/). All are 1920x1200.
				cover: z
					.string()
					.regex(/^[\w-]+\.jpg$/)
					.optional(),
				// What the cover shows, in the page's language: og:image:alt and the
				// JSON-LD image caption. Required on blog posts (scripts/check-site.mjs).
				coverAlt: z.string().optional(),
				// Products a blog post compares Picky with, for JSON-LD `mentions`.
				mentions: z.array(z.object({ name: z.string(), url: z.string().url() })).optional(),
			}),
		}),
	}),
};
