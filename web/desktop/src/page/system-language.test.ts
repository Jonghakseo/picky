import { expect, it } from "vitest";
import { lookOf } from "../hub/look";
import { systemLanguage } from "./system-language";

const chosen = (appLanguage?: string) => (appLanguage === undefined ? undefined : { core: null, app: { revision: 1, file: "saved", values: { appLanguage }, secrets: {} }, values: {} }) as never;

// parity: P26-168, P26-169
it("is the first language of the user's list that Picky speaks, unless the settings name one", () => {
  const spoken = (preferred: string[], appLanguage?: string) => lookOf(chosen(appLanguage), systemLanguage(preferred)).locale;
  expect([spoken(["ko-KR", "en-US"]), spoken(["ja-JP", "ko", "en-US"]), spoken(["en_GB", "ko"]), spoken(["fr-FR", "de"]), spoken([]), spoken(["kok-IN"])]).toEqual(["ko", "ko", "en", "en", "en", "en"]);
  expect([spoken(["ko-KR"], "system"), spoken(["ko-KR"], "en"), spoken(["en-US"], "ko")]).toEqual(["ko", "en", "ko"]);
});
