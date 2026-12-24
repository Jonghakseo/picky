import { describe, expect, it } from "vitest";
import { mergeToolFileMutation } from "./changed-files.js";

describe("a file changed by a tool call", () => {
  it.each([
    ["C:\\work\\repo\\src\\a.ts", "src/a.ts"],
    ["c:/work/repo/src/a.ts", "src/a.ts"],
    ["/c/work/repo/src/a.ts", "src/a.ts"],
    ["D:\\other\\a.ts", "D:\\other\\a.ts"],
    ["C:\\work\\repo2\\a.ts", "C:\\work\\repo2\\a.ts"],
  ])("is stored on Windows as git writes it: %s", (filePath, stored) => {
    expect(mergeToolFileMutation([], { filePath }, "C:\\work\\repo", "win32")).toEqual([{ path: stored, status: "M" }]);
  });

  it("is the entry the agent already wrote on Windows, not a second one", () => {
    const written = [{ path: "src/a.ts", status: "A", summary: "new parser" }];
    expect(mergeToolFileMutation(written, { filePath: "C:\\work\\repo\\src\\a.ts" }, "C:\\work\\repo", "win32")).toBe(written);
  });

  it("keeps a backslash in a POSIX name", () => {
    expect(mergeToolFileMutation([], { filePath: "/work/repo/a\\b.ts", fileExistedBefore: false }, "/work/repo", "darwin")).toEqual([{ path: "a\\b.ts", status: "A" }]);
  });
});
