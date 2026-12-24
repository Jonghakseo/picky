import { describe, expect, it } from "vitest";
import { decodeInputText } from "./input-text.js";

describe("text on standard input", () => {
  it("is UTF-8 on every platform", () => {
    for (const platform of ["darwin", "win32"] as const) expect(decodeInputText(Buffer.from("한글\n"), platform)).toBe("한글\n");
  });

  it("follows the byte order mark a Windows program writes", () => {
    expect(decodeInputText(Buffer.from("\ufeff한글"), "win32")).toBe("한글");
    expect(decodeInputText(Buffer.from("\ufeff한글", "utf16le"), "win32")).toBe("한글");
  });

  it("refuses Korean text in the console's code page instead of sending broken letters", () => {
    const korean949 = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]);
    expect(() => decodeInputText(korean949, "win32")).toThrow(/not UTF-8/);
    expect(() => decodeInputText(korean949, "darwin")).not.toThrow();
  });
});
