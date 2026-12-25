import { describe, expect, it } from "vitest";

import {
  cursorPosition,
  mentionKind,
  movedSelectionIndex,
  parseAppliedCompletion,
  parseAutocompleteCapabilities,
  shouldForceOnTab,
  shouldQueryAutocomplete,
  textOffset,
} from "./autocomplete";

describe("caret position", () => {
  it("maps a text offset to a line and column and back", () => {
    const text = "first\nsecond line\nthird";
    const position = cursorPosition(text, 9);
    expect(position).toEqual({ lines: ["first", "second line", "third"], line: 1, column: 3 });
    expect(textOffset(position!.lines, position!.line, position!.column)).toBe(9);
  });

  it("treats the end of a line as that line, not the start of the next", () => {
    expect(cursorPosition("ab\ncd", 2)).toMatchObject({ line: 0, column: 2 });
    expect(cursorPosition("ab\ncd", 3)).toMatchObject({ line: 1, column: 0 });
  });

  it("rejects an offset outside the text", () => {
    expect(cursorPosition("abc", 4)).toBeNull();
    expect(cursorPosition("abc", -1)).toBeNull();
  });
});

describe("when the daemon is asked", () => {
  it("asks for a leading slash, an at-mention, and a trigger character, and for nothing else", () => {
    expect(shouldQueryAutocomplete("/review src", undefined, [])).toBe(true);
    expect(shouldQueryAutocomplete("look at @src/ma", undefined, [])).toBe(true);
    expect(shouldQueryAutocomplete('open "@docs', undefined, [])).toBe(true);
    expect(shouldQueryAutocomplete("see #123", undefined, ["#"])).toBe(true);
    expect(shouldQueryAutocomplete("see #123", undefined, [])).toBe(false);
    expect(shouldQueryAutocomplete("a sentence ending.", undefined, [])).toBe(false);
    expect(shouldQueryAutocomplete("./src/x", undefined, [])).toBe(false);
  });

  it("reads only the line before the caret, so an at-mention further on does not count", () => {
    expect(shouldQueryAutocomplete("plain text @src", 5, [])).toBe(false);
    expect(shouldQueryAutocomplete("first\n@src", undefined, [])).toBe(true);
    expect(shouldQueryAutocomplete("@src\nplain", undefined, [])).toBe(false);
  });

  it("takes Tab for a forced query only when there is a word before the caret", () => {
    expect(shouldForceOnTab("cat src/ma", undefined)).toBe(true);
    expect(shouldForceOnTab("", undefined)).toBe(false);
    expect(shouldForceOnTab("cat ", undefined)).toBe(false);
    expect(shouldForceOnTab("line\n", undefined)).toBe(false);
  });
});

describe("selection", () => {
  it("wraps in both directions", () => {
    expect(movedSelectionIndex(0, 3, "up")).toBe(2);
    expect(movedSelectionIndex(2, 3, "down")).toBe(0);
    expect(movedSelectionIndex(1, 3, "down")).toBe(2);
    expect(movedSelectionIndex(5, 0, "down")).toBe(0);
  });

  it("marks only at-mention rows as files or folders", () => {
    expect(mentionKind("@sr", { value: "@src/", label: "src/" })).toBe("folder");
    expect(mentionKind("@RE", { value: "@README.md ", label: "README.md" })).toBe("file");
    expect(mentionKind("/re", { value: "review", label: "review" })).toBeNull();
    expect(mentionKind(undefined, { value: "x", label: "x" })).toBeNull();
  });
});

describe("daemon answers", () => {
  it("reads an applied completion as text and a caret offset across lines", () => {
    expect(parseAppliedCompletion({ lines: ["look at @src/ ", "next"], cursorLine: 1, cursorCol: 2 })).toEqual({
      text: "look at @src/ \nnext",
      caret: 17,
    });
    expect(parseAppliedCompletion({ lines: ["a"], cursorLine: 3, cursorCol: 0 })).toBeNull();
    expect(parseAppliedCompletion(null)).toBeNull();
  });

  // parity: P23-071
  it("treats an unreadable capabilities answer as no autocomplete", () => {
    expect(parseAutocompleteCapabilities(undefined)).toEqual({ generation: 0, triggerCharacters: [] });
    expect(parseAutocompleteCapabilities({ generation: 2, triggerCharacters: ["#", 4] })).toEqual({ generation: 2, triggerCharacters: ["#"] });
  });
});
