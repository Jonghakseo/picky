import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { setLocale } from "@ui/i18n";
import { personaSeeds } from "./persona-seeds";

/** The seeds' words as `build.mjs` takes them: from the Mac app's catalog. */
function catalog(language: "en" | "ko"): Record<string, string> {
  const { strings } = JSON.parse(readFileSync(join(process.cwd(), "../Picky/Resources/Localizable.xcstrings"), "utf8")) as { strings: Record<string, { localizations?: Record<string, { stringUnit?: { value: string } }> }> };
  return Object.fromEntries(Object.entries(strings).flatMap(([key, { localizations }]) => (key.includes(".virtual.seed.") ? [[key, localizations![language]!.stringUnit!.value]] : [])));
}
const page = globalThis as { __STRINGS__?: unknown };
afterEach(() => { delete page.__STRINGS__; });

// parity: P17-169
it("offers the Mac's six starting personas in the language of the app, and none while a string is missing", () => {
  page.__STRINGS__ = { en: catalog("en"), ko: catalog("ko") };
  const [english, korean] = (["en", "ko"] as const).map((language) => { setLocale(language); return personaSeeds(); });
  for (const personas of [english!, korean!]) {
    // Thinking partner, devil's advocate, Socratic questioner, interviewer, investor, demanding customer.
    expect(personas.map(({ opens, feedback }) => [opens, feedback !== ""])).toEqual([["me", false], ["persona", true], ["persona", false], ["persona", true], ["me", false], ["persona", false]]);
    expect(personas.every(({ name, description }) => name.length <= 60 && description.length <= 2_000)).toBe(true);
  }
  expect(korean!.every(({ name, description }, index) => name !== english![index]!.name && /[가-힣]/.test(description))).toBe(true);
  page.__STRINGS__ = { en: {}, ko: {} };
  setLocale("en");
  expect(personaSeeds()).toEqual([]);
});
