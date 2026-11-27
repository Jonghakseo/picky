import type { Lang } from "../lib/design";
import { after, placeholder, type FilmSpec } from "./spec-kit";

// Film D, PR 챙기는 법. Its screens are not in yet: an empty panel stands in for them.
// CI and the push back are checked on the CI line, the review on its own.
export function filmD(lang: Lang): FilmSpec {
	return placeholder("d", lang, after("d", lang), [
		["ci", 1],
		["review", 2],
		["ci", 2],
	]);
}
