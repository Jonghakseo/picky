/**
 * How the meeting prompts keep a model in the language of what it reads.
 *
 * "Write it in the transcript's language" did not hold a small model. gpt-6-luna, the OpenAI bundle's fast model and so its default
 * for meeting notes, wrote the notes of an English transcript in Spanish, its live candidates in Japanese, Spanish, or Russian, and
 * the briefing of an English meeting half in Korean (2026-11-28, with the product's own prompts; a Korean transcript stayed Korean).
 * With no language rule at all it kept English, so the rule itself set it off. Two things held it in every run measured, and every
 * prompt here uses both: its rule names what an English and a Korean source get and forbids translating, and its tool's first field
 * is the language, so the model names the language before it writes anything else. The measurements are in
 * docs/meeting-mode-implementation.md ("회의 글의 언어").
 */

/** The field's name in every tool. It steers the model; nothing reads it back. */
export const LANGUAGE_FIELD = "language";

/**
 * The language field of a tool, to be listed first in `properties` and `required`: a model fills a tool's fields in their order.
 * `source` says where the language is read from, as a clause that follows "The language" ("the transcript's lines are written in").
 */
export function languageProperty(source: string): { type: "string"; description: string } {
  return { type: "string", description: `The language ${source}, as its English name (for example English, Korean, Japanese). Every other field is written in this language.` };
}
