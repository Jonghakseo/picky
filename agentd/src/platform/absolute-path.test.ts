import { describe, expect, it } from "vitest";
import { isAbsoluteFilePath } from "./absolute-path.js";

describe("a file's full path", () => {
  const windowsOnly = ["C:\\a.pdf", "c:/Users/me/a.pdf", "\\\\server\\share\\a.pdf"];
  const never = ["a.pdf", "./a.pdf", "~/a.pdf", "C:a.pdf", "C:", "\\a.pdf", "\\\\server", "file:///a.pdf", ""];

  it.each(["darwin", "linux"] as const)("starts with a slash on %s, and nothing else does", (platform) => {
    expect(isAbsoluteFilePath("/Users/me/a.pdf", platform)).toBe(true);
    for (const value of [...windowsOnly, ...never]) expect(isAbsoluteFilePath(value, platform), value).toBe(false);
  });

  it("has a drive or a network folder on Windows, where a slash stays accepted", () => {
    for (const value of [...windowsOnly, "/Users/me/a.pdf"]) expect(isAbsoluteFilePath(value, "win32"), value).toBe(true);
    for (const value of never) expect(isAbsoluteFilePath(value, "win32"), value).toBe(false);
  });
});
