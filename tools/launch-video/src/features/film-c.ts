import type { Lang } from "../lib/design";
import { after, placeholder, type FilmSpec } from "./spec-kit";

// Film C, 회의록 쓰는 법. Its screens are not in yet: an empty panel stands in for them.
// A chore is checked as Picky does it: recording, notes, hand-off.
export function filmC(lang: Lang): FilmSpec {
	return placeholder("c", lang, after("c", lang), [
		["record", 2],
		["notes", 2],
		["handoff", 3],
	]);
}
