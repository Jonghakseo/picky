import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { failureCopy, messengerFailureText } from "./failure-copy.js";

const catalog = (JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
  strings: Record<string, { localizations: Record<"ko" | "en", { stringUnit: { value: string } }> }>;
}).strings;

describe("messenger failure copy", () => {
  it.each(["ko", "en"] as const)("says what the Mac and the phone say (%s)", (language) => {
    const sentence = (key: string, ...values: string[]) => values.reduce(
      (text, value, index) => text.replace(`%${index + 1}$@`, value), catalog[key]!.localizations[language].stringUnit.value);
    const copy = failureCopy(language);
    for (const [reason, text] of Object.entries(copy.request)) expect(text).toBe(sentence(`failure.request.${reason}`));
    expect(copy.providerAuthRequired).toBe(sentence("main.reply.providerAuthRequired"));
    expect(copy.account("A", "b")).toBe(sentence("failure.account", "A", "b"));
    expect(copy.signInOnMac("A")).toBe(sentence("failure.signIn.onMac", "A"));
    expect(copy.signedOutOnMac("A")).toBe(sentence("failure.signIn.onMac.signedOut", "A"));
    expect(copy.signInUnsupported("A")).toBe(sentence("failure.signIn.unsupported", "A"));
    expect(copy.explanation("x")).toBe(sentence("failure.explanation", "x"));
  });

  it("sends the user to the Mac only for an account Picky can sign in to", () => {
    const text = (provider: string) => messengerFailureText({ code: "providerSignInRequired", params: { provider, cause: "expired", accountLabel: "me@example.com" } }, "en");
    expect(text("anthropic")).toContain("Your Claude (me@example.com) sign-in has expired");
    expect(text("anthropic")).toContain("on your Mac");
    expect(messengerFailureText({ code: "providerSignInRequired", params: { provider: "anthropic", cause: "signedOut" } }, "en")).toContain("You’re signed out of Claude");
    expect(text("github-copilot")).toContain("Picky can’t sign in to this account again");
  });
});
