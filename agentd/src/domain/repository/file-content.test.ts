import { describe, expect, it } from "vitest";
import { countTextLines, decodeUtf8Lossy, isBinaryContent, splitTextLines } from "./file-content.js";

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

describe("countTextLines", () => {
  it("counts a last line without a newline and an empty file as no lines", () => {
    expect(countTextLines(text("x\ny\nz\n"))).toBe(3);
    expect(countTextLines(text("x\ny\nz"))).toBe(3);
    expect(countTextLines(text("\n\n"))).toBe(2);
    expect(countTextLines(new Uint8Array())).toBe(0);
  });
});

describe("isBinaryContent", () => {
  it("finds a NUL in the first 8,000 bytes only", () => {
    expect(isBinaryContent(bytes(0x42, 0x00, 0x42))).toBe(true);
    expect(isBinaryContent(text("plain text"))).toBe(false);
    const late = new Uint8Array(9_000).fill(0x61);
    late[8_000] = 0;
    expect(isBinaryContent(late)).toBe(false);
    late[7_999] = 0;
    expect(isBinaryContent(late)).toBe(true);
  });
});

describe("text decoding", () => {
  it("keeps non-UTF-8 bytes as U+FFFD instead of failing", () => {
    expect(decodeUtf8Lossy(bytes(0x61, 0xff, 0x62))).toBe("a\uFFFDb");
  });

  it("keeps a leading byte order mark", () => {
    expect(decodeUtf8Lossy(bytes(0xef, 0xbb, 0xbf, 0x61))).toBe("\uFEFFa");
  });

  it("splits lines without a trailing empty line and drops CR of CRLF", () => {
    expect(splitTextLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(splitTextLines("a\nb")).toEqual(["a", "b"]);
    expect(splitTextLines("\n")).toEqual([""]);
    expect(splitTextLines("")).toEqual([]);
  });
});
