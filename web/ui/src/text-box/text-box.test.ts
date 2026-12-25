import { describe, expect, it } from "vitest";
import { TextHistory, type TextState } from "./history";
import { historyAction, isComposingKey, isReturn, returnAction } from "./keys";

const press = (held: Partial<Parameters<typeof returnAction>[0]> = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...held });

describe("Return", () => {
  // parity: P13-206, P14-146
  it("submits, with Shift only where the box has a submit of its own, and starts a line with Alt; other chords do nothing", () => {
    expect([press(), press({ shiftKey: true }), press({ altKey: true }), press({ ctrlKey: true }), press({ metaKey: true }), press({ altKey: true, shiftKey: true })].map((held) => returnAction(held)))
      .toEqual(["submit", "submitOwn", "newLine", "nothing", "nothing", "nothing"]);
    expect([{ key: "Enter", code: "NumpadEnter" }, { key: "Process", code: "Enter" }, { key: "a", code: "KeyA" }].map(isReturn)).toEqual([true, true, false]);
  });

  // parity: P13-207
  it("starts a line in a box for paragraphs, and submits with Ctrl", () => {
    expect([press(), press({ shiftKey: true }), press({ altKey: true }), press({ ctrlKey: true }), press({ metaKey: true }), press({ ctrlKey: true, shiftKey: true })].map((held) => returnAction(held, true)))
      .toEqual(["newLine", "newLine", "newLine", "submit", "submit", "nothing"]);
  });

  // parity: P13-205
  it("is an input method's while it composes, also the press Chrome reports as 229", () => {
    expect([{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }, { isComposing: false, keyCode: 13 }].map(isComposingKey)).toEqual([true, true, false]);
  });
});

describe("undo", () => {
  const at = (text: string, start = text.length, end = start): TextState => ({ text, start, end });

  // parity: P13-214
  it("is asked for by the key's place, also while the keyboard writes Hangul", () => {
    const key = (code: string, letter: string, held = {}) => historyAction({ ...press({ ctrlKey: true, ...held }), code, key: letter });
    expect([key("KeyZ", "z"), key("KeyZ", "ㅋ"), key("KeyZ", "Z", { shiftKey: true }), key("KeyY", "y"), key("KeyZ", "z", { ctrlKey: false }), key("KeyA", "a")]).toEqual(["undo", "undo", "redo", "redo", undefined, undefined]);
    // Another layout has its Z elsewhere.
    expect(key("KeyY", "z")).toBe("undo");
  });

  // parity: P13-214
  it("takes back typing as one step until the caret moves, a line ends or the user rests, and forgets what was replaced", () => {
    const history = new TextHistory();
    history.record(at(""), at("a"), "insertText", 0);
    history.record(at("a"), at("ab"), "insertText", 100);
    history.record(at("ab", 0), at("xab", 1), "insertText", 200);
    history.record(at("xab", 1), at("xyab", 2), "insertText", 9_000);
    expect(history.step("undo", at("xyab", 2))).toEqual(at("xab", 1));
    expect(history.step("undo", at("xab", 1))).toEqual(at("ab", 0));
    expect(history.step("undo", at("ab", 0))).toEqual(at(""));
    expect(history.step("undo", at(""))).toBeUndefined();
    expect(history.step("redo", at(""))).toEqual(at("ab", 0));
    history.record(at("ab"), at("abc"), "insertText", 10_000);
    expect(history.step("redo", at("abc"))).toBeUndefined();
    history.clear();
    expect(history.step("undo", at("abc"))).toBeUndefined();
  });
});
