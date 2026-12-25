import { describe, expect, it } from "vitest";
import { startledCry } from "../overlay/view/Bubbles";
import { quickInputRecipient } from "./QuickInput";

describe("Quick Input's draft", () => {
  // parity: P14-149, P13-048
  it("goes to the armed Pickle, by its trimmed name, else to the main agent", () => {
    expect([quickInputRecipient(undefined, undefined), quickInputRecipient("  ", "Pickle")]).toEqual([{ kind: "main" }, { kind: "main" }]);
    expect(quickInputRecipient("  pickle-session  ", "  Investigate logs  ")).toEqual({ kind: "pickle", id: "pickle-session", name: "Investigate logs" });
    // No catalog is loaded here, so the fallback shows as its key.
    expect(quickInputRecipient("p", " \n\t ")).toEqual({ kind: "pickle", id: "p", name: "common.pickle" });
  });
});

describe("a startled mascot", () => {
  // parity: P15-050
  it("cries out in Picky's language", () => {
    expect(["ko-KR", "en", "pt_BR", "it", "xx"].map(startledCry)).toEqual(["꺄악", "Eek!", "Ai!", "Ah!", "Eek!"]);
  });
});
