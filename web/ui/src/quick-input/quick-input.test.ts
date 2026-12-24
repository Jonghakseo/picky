import { describe, expect, it } from "vitest";
import { startledCry } from "../overlay/view/Bubbles";
import { draftKey, quickInputRecipient } from "./QuickInput";

const press = (key: string, changes: Partial<Parameters<typeof draftKey>[0]> = {}) => draftKey({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, keyCode: 0, ...changes });

describe("Quick Input's draft", () => {
  // parity: P14-146, P13-206
  it("sends with Enter and starts a line with Alt+Enter; other chords do nothing", () => {
    expect([press("Enter"), press("Enter", { altKey: true }), press("Enter", { shiftKey: true }), press("Enter", { ctrlKey: true }), press("Escape"), press("a")]).toEqual(["send", "newline", "ignore", "ignore", "close", "type"]);
  });

  // parity: P13-205
  it("leaves every key to an input method that composes", () => {
    expect([press("Enter", { isComposing: true }), press("Escape", { isComposing: true }), press("Process", { keyCode: 229 })]).toEqual(["type", "type", "type"]);
  });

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
