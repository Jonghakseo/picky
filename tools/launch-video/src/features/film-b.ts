import type { Lang } from "../lib/design";
import { after, placeholder, type FilmSpec } from "./spec-kit";

// Film B, 견적서 비교하는 법. Its screens are not in yet: an empty panel stands in for them.
// The Pickle does all three chores; the table arrives on the report line.
export function filmB(lang: Lang): FilmSpec {
	return placeholder("b", lang, after("b", lang), [
		["report", 0.25],
		["report", 0.5],
		["report", 0.75],
	]);
}
