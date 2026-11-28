import type { Lang } from "../lib/design";
import { ease, tween } from "../lib/motion";
import cuesEn from "./cues.en.json";
import cuesKo from "./cues.ko.json";
import script from "./script.json";

// The four feature films share one bed and one bar plan (docs/feature-films.md section 2):
// bar n starts at (n - 1) bars, the first at 0 s. The tempo, the film's length, and how much
// faster than recorded the takes play come from the cue sheet, which audio/preview.py writes
// from audio/cuts-close-up.json. Changing the films' tempo is a change there, not here.
const tempo = cuesKo as unknown as { bpm: number; length: number; rate?: number };
export const BAR = 240 / tempo.bpm;
export const BEAT = BAR / 4;
export const LENGTH = tempo.length;
/** The takes were recorded at the track's own tempo; at a faster one they play this much faster, pitch kept. */
export const VOICE_RATE = tempo.rate ?? 1;

/** Seconds at a bar (1-based) and a beat inside it (0-based, may be fractional). */
export const at = (bar: number, beat = 0): number => (bar - 1) * BAR + beat * BEAT;

/** The nearest eighth note: things that follow the voice still land on the music's grid (at most 0.14 s off). */
export const snap = (seconds: number): number => Math.round(seconds / (BEAT / 2)) * (BEAT / 2);

export type FilmId = "a" | "b" | "c" | "d";
export const films: readonly FilmId[] = ["a", "b", "c", "d"];

type Span = { at: number; text: string | null };
export type Cue = {
	id: string;
	bar: number;
	start: number;
	seconds: number;
	text: string | null;
	end?: number;
	phrases?: Span[];
	words?: Span[];
	groups?: number[];
};
type Sheet = { voice: string; films: Record<FilmId, Cue[]> };

// audio/preview.py writes the cue sheet from the takes; nothing here types a line's time by hand.
const sheets: Partial<Record<Lang, Sheet>> = { ko: cuesKo as unknown as Sheet, en: cuesEn as unknown as Sheet };

export function cueSheet(lang: Lang): Sheet {
	const sheet = sheets[lang];
	if (!sheet) throw new Error(`No cue sheet for ${lang}. Run audio/preview.py --name <voice> --lang ${lang}.`);
	return sheet;
}

export function cue(film: FilmId, lang: Lang, id: string): Cue {
	const found = cueSheet(lang).films[film].find((line) => line.id === id);
	if (!found) throw new Error(`No cue ${film}-${id}`);
	return found;
}

/** The lines the narrator speaks, in order. */
export const spokenLines = (film: FilmId, lang: Lang): Cue[] =>
	cueSheet(lang).films[film].filter((line) => line.seconds > 0);

type Words = Record<Lang, string>;
type Line = { id: string; bar: number; vo?: Words; say?: Words; do?: Words };
type FilmScript = {
	title: Words;
	answer: Words;
	doer: Words;
	chores: Words[];
	lines: Line[];
};
const scripts = script.films as Record<FilmId, FilmScript>;

/**
 * The film's words from script.json. `say` or `do` is the one thing the user says or presses in bars 6 to 8.
 * A title or an answer may carry line breaks (the English ones do: their words are longer than a line of the
 * large type); `flat` gives the same words on one line.
 */
export function words(film: FilmId, lang: Lang) {
	const source = scripts[film];
	const mine = source.lines.find((line) => line.id === "say" || line.id === "do");
	const more = source.lines.find((line) => line.id === "say-more");
	return {
		title: source.title[lang],
		answer: source.answer[lang],
		doer: source.doer[lang],
		chores: source.chores.map((chore) => chore[lang]),
		say: mine?.say?.[lang],
		press: mine?.do?.[lang],
		sayMore: more?.say?.[lang],
	};
}

export const flat = (text: string): string => text.replace(/\n/g, " ");

/**
 * How far the music sits under the voice at `t`: 0 with no line, 1 while a line is spoken.
 * It goes down just before a line and comes back up after it, both on the camera curve.
 */
export function duck(t: number, lines: readonly Cue[]): number {
	let amount = 0;
	for (const line of lines) {
		const end = line.end ?? line.start + line.seconds;
		const down = tween(t, line.start - 0.3, line.start, 0, 1, ease.inOut);
		const up = tween(t, end + 0.1, end + 0.8, 0, 1, ease.inOut);
		amount = Math.max(amount, down * (1 - up));
	}
	return amount;
}
