import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";
import { z } from "astro/zod";

export const collections = {
	docs: defineCollection({
		loader: docsLoader(),
		schema: docsSchema({
			extend: z.object({
				// Changelog entries (src/content/docs/changelog/<version>.md).
				releaseDate: z.coerce.date().optional(),
				// Blog posts (src/content/docs/blog/<slug>.md and ko/blog/<slug>.md).
				publishedDate: z.coerce.date().optional(),
			}),
		}),
	}),
};
