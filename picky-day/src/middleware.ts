// Keeps screen-reader-only heading anchor labels out of search snippets.
//
// Starlight adds a hidden "Section titled “Install”" (ko: "섹션 제목: “설치”")
// label to every heading's anchor link. Google read those labels as page text
// and showed them in result snippets. `data-nosnippet` hides them from snippets
// while screen readers still announce them. Starlight's own rehype plugin runs
// after any user plugin, so the rendered HTML is the first place to add it.
import { defineMiddleware } from "astro:middleware";

const ANCHOR_LABEL = /<span class="sr-only" data-pagefind-ignore(="")?>(?=[^<]*<\/span><\/a>)/g;

export const onRequest = defineMiddleware(async (_context, next) => {
	const response = await next();
	if (!response.headers.get("content-type")?.includes("text/html")) return response;
	const html = await response.text();
	return new Response(html.replace(ANCHOR_LABEL, '<span class="sr-only" data-pagefind-ignore data-nosnippet>'), {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
});
