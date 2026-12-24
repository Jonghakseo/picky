import { describe, expect, it } from "vitest";
import { absolutePathArgument, nativePathArgument, resolvePathArgument } from "./path-argument.js";

describe("a path on the command line", () => {
  const windows = { platform: "win32" as const, home: "C:\\Users\\me", env: { PICKY_MSYS_TMP: "C:/Temp" } };

  it.each([
    ["notes\\a.md", "C:\\work\\notes\\a.md"],
    ["~\\a.md", "C:\\Users\\me\\a.md"],
    ["/c/repo", "C:\\repo"],
    ["/tmp/a.md", "C:\\Temp\\a.md"],
    ["D:/x/../y", "D:\\y"],
    ["/abs/a.pdf", "C:\\abs\\a.pdf"],
  ])("is found from Windows: %s", (value, expected) => {
    expect(resolvePathArgument("C:\\work", value, windows)).toBe(expected);
    expect(absolutePathArgument("C:\\work", value, windows)).toBe(expected);
  });

  it("means on a Mac what the shell passed", () => {
    const mac = { platform: "darwin" as const, home: "/Users/me" };
    expect(resolvePathArgument("/work", "~/a", mac)).toBe("/work/~/a");
    expect(resolvePathArgument("/work", "/c/x", mac)).toBe("/c/x");
    expect(nativePathArgument("notes/../a.md", mac)).toBe("notes/../a.md");
    expect(absolutePathArgument("/work", "/a/../b.pdf", mac)).toBe("/a/../b.pdf");
  });
});
