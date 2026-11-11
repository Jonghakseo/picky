import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shownPickleTitle, titleForEmptyPickleSession } from "./pickle-placeholder-title.js";

const contract = JSON.parse(readFileSync(new URL("../../../contracts/pickle-placeholder-title/cases.json", import.meta.url), "utf8")) as {
  placeholders: { label: string; cwd: string | null; title: string; word: string; shown: string }[];
  otherTitles: string[];
};

describe("the title of a Pickle nobody has named yet", () => {
  it.each(contract.placeholders)("$label: the daemon stores it in English and a client shows its own word", (entry) => {
    expect(titleForEmptyPickleSession({ cwd: entry.cwd ?? undefined })).toBe(entry.title);
    expect(shownPickleTitle(entry.title, entry.word)).toBe(entry.shown);
  });

  it.each(contract.otherTitles)("leaves a real name alone: %j", (title) => {
    expect(shownPickleTitle(title, "새 피클")).toBe(title);
  });
});
