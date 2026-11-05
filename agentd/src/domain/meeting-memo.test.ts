import { describe, expect, it } from "vitest";
import { appendMemoLine, meetingMemo, memoLine, mergeMemo } from "./meeting-memo.js";

describe("meetingMemo", () => {
  it("makes line breaks plain, trims the ends, and turns empty text into a clear", () => {
    expect(meetingMemo("\r\n- a\r\n- b\r  \n")).toBe("- a\n- b");
    expect(meetingMemo(" \n ")).toBeNull();
  });
});

describe("memoLine", () => {
  it("writes the time when there is one, with minutes past 59, and keeps a card memo to one line", () => {
    expect(memoLine("가격 이야기", 125_000)).toBe("- 02:05 가격 이야기");
    expect(memoLine("late", 3_725_000)).toBe("- 62:05 late");
    expect(memoLine("  첫 줄 \n\n  둘째 줄\r\n셋째  ")).toBe("- 첫 줄 둘째 줄 셋째");
    expect(memoLine("a  b")).toBe("- a  b");
  });
});

describe("appendMemoLine", () => {
  it("starts the document without a leading line break", () => {
    expect(appendMemoLine(undefined, "- a")).toBe("- a");
    expect(appendMemoLine("", "- a")).toBe("- a");
    expect(appendMemoLine("- a", "- b")).toBe("- a\n- b");
  });
});

describe("mergeMemo", () => {
  it("takes the text when the memo is what the editor opened", () => {
    expect(mergeMemo("- a", "- a", "- a2")).toEqual({ memo: "- a2" });
    expect(mergeMemo(undefined, "", "new")).toEqual({ memo: "new" });
  });

  it("keeps the lines appended since, after the text", () => {
    expect(mergeMemo("- a\n- b\n- c", "- a", "- a2")).toEqual({ memo: "- a2\n- b\n- c" });
    expect(mergeMemo("- a\n- b", "- a", "")).toEqual({ memo: "- b" });
    expect(mergeMemo("- b", "", "mine")).toEqual({ memo: "mine\n- b" });
    expect(mergeMemo("- a\r\n- b", "- a", "x")).toEqual({ memo: "x\n- b" });
  });

  it("is a conflict when anything else changed", () => {
    expect(mergeMemo("- other", "- a", "- a2")).toEqual({ conflict: true });
    expect(mergeMemo("- ab", "- a", "- a2")).toEqual({ conflict: true });
    expect(mergeMemo(undefined, "- a", "x")).toEqual({ conflict: true });
  });
});
