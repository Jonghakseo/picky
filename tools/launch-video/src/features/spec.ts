import type { Lang } from "../lib/design";
import { filmA } from "./film-a";
import { filmB } from "./film-b";
import { filmC } from "./film-c";
import { filmD } from "./film-d";
import type { FilmSpec } from "./spec-kit";
import type { FilmId } from "./timing";

export type { FilmSpec, SceneProps, Segment, Sound } from "./spec-kit";

/** A film's screens, camera, and cues. Each film has a file of its own. */
export function filmSpec(film: FilmId, lang: Lang): FilmSpec {
	switch (film) {
		case "a":
			return filmA(lang);
		case "b":
			return filmB(lang);
		case "c":
			return filmC(lang);
		case "d":
			return filmD(lang);
	}
}
