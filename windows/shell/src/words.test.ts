import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { WORDS } from "./words";

it("the shell's words are the catalog's", () => {
  const { strings } = JSON.parse(readFileSync(new URL("../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }> };
  for (const { key, en, ko } of Object.values(WORDS)) expect({ en, ko }, key).toEqual({ en: strings[key]!.localizations.en!.stringUnit.value, ko: strings[key]!.localizations.ko!.stringUnit.value });
});
