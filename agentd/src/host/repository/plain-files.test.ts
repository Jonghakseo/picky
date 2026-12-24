import { describe, expect, it } from "vitest";
import { resolveInsideRoot } from "./plain-files.js";

describe("resolveInsideRoot", () => {
  it("joins a listed path to a Windows root and refuses what leaves it, in either separator", () => {
    const resolve = (relativePath: string, root = "C:\\work\\repo") => resolveInsideRoot(root, relativePath, "win32");
    expect(resolve("src/a.ts")).toBe("C:\\work\\repo\\src\\a.ts");
    expect(resolve("src/../a.ts", "C:/work/repo")).toBe("C:\\work\\repo\\a.ts");
    expect(resolve("a.ts", "C:\\")).toBe("C:\\a.ts");
    for (const outside of ["", ".", "..", "../x", "a\\..\\..\\x", "..\\repo2\\x", "C:\\Windows\\win.ini", "D:x", "a.ts::$DATA", "a.ts:hidden"]) {
      expect(resolve(outside), outside).toBeUndefined();
    }
  });

  it("takes a backslash and a colon as parts of a name on POSIX", () => {
    expect(resolveInsideRoot("/work/repo", "a\\..\\b:c", "darwin")).toBe("/work/repo/a\\..\\b:c");
    expect(resolveInsideRoot("/work/repo", "../repo2/x", "darwin")).toBeUndefined();
  });
});
