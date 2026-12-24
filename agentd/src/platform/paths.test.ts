import { describe, expect, it } from "vitest";
import { expandHome, folderKey, isInside, normalizeFolder, resolveBelow, safeFileName, toForwardSlashes, toNativePath } from "./paths.js";

describe("expandHome", () => {
  it.each([
    ["~", "win32", "C:\\Users\\me"],
    ["~/a/b", "win32", "C:\\Users\\me\\a\\b"],
    ["~\\a", "win32", "C:\\Users\\me\\a"],
    ["~other\\a", "win32", "~other\\a"],
  ] as const)("%s on %s", (value, platform, expected) => {
    expect(expandHome(value, "C:\\Users\\me", platform)).toBe(expected);
  });

  it("leaves a backslash alone on POSIX, where it is part of a name", () => {
    expect(expandHome("~/a", "/Users/me", "darwin")).toBe("/Users/me/a");
    expect(expandHome("~\\a", "/Users/me", "darwin")).toBe("~\\a");
  });
});

describe("toNativePath", () => {
  it.each([
    ["/c/Users/x/a.md", "C:\\Users\\x\\a.md"],
    ["/cygdrive/d/x", "D:\\x"],
    ["/mnt/c/x", "C:\\x"],
    ["/c", "C:\\"],
    ["/tmp/x", "/tmp/x"],
    ["//server/share", "//server/share"],
    ["C:/Users/x", "C:/Users/x"],
    ["c/x", "c/x"],
  ])("%s becomes %s", (value, expected) => {
    expect(toNativePath(value, "win32")).toBe(expected);
  });

  it("changes nothing on POSIX", () => {
    expect(toNativePath("/c/Users/x", "darwin")).toBe("/c/Users/x");
  });
});

describe("isInside", () => {
  it.each([
    ["C:\\fo", "C:\\foo", false],
    ["C:\\foo", "c:/FOO/bar.txt", true],
    ["C:\\foo\\", "C:\\foo", true],
    ["C:\\", "C:\\foo", true],
    ["C:\\foo", "C:\\foo\\..\\bar", false],
    ["C:\\foo", "C:\\foo\\..bar", true],
    ["C:\\foo", "D:\\foo\\bar", false],
    ["\\\\srv\\share\\a", "\\\\SRV\\share\\a\\b", true],
    ["C:\\foo", "bar", false],
    ["C:\\w", "/c/w/x", true],
    ["/c/w", "C:\\w\\x", true],
    ["C:\\", "/d/secret", false],
    ["D:\\", "/d/secret", true],
    ["\\", "\\w\\x", false],
    ["\\w", "/w/x", false],
  ])("win32: %s holds %s: %s", (parent, child, expected) => {
    expect(isInside(parent, child, "win32")).toBe(expected);
  });

  it.each([
    ["/a/fo", "/a/foo", false],
    ["/a", "/a/b", true],
    ["/a", "/a", true],
    ["/", "/a", true],
    ["/a", "/A/b", false],
    ["/a", "/a/../b", false],
  ])("posix: %s holds %s: %s", (parent, child, expected) => {
    expect(isInside(parent, child, "darwin")).toBe(expected);
  });
});

describe("folder identity", () => {
  it("is one for every spelling of a Windows folder", () => {
    const spellings = ["C:\\Work", "C:\\Work\\", "C:/Work", "c:\\work", "/c/Work", "C:\\x\\..\\Work"];
    expect(new Set(spellings.map((folder) => folderKey(folder, "win32"))).size).toBe(1);
    expect(folderKey("C:\\Work2", "win32")).not.toBe(folderKey("C:\\Work", "win32"));
  });

  it("keeps the case of the names in the spelling that is stored and shown", () => {
    expect(normalizeFolder("c:/Users/Me/", "win32")).toBe("C:\\Users\\Me");
    expect(normalizeFolder("c:", "win32")).toBe("C:\\");
    expect(normalizeFolder("C:\\", "win32")).toBe("C:\\");
  });

  it("is the normalized path on POSIX, with its case", () => {
    expect(folderKey("/a//b/../C/", "darwin")).toBe("/a/C");
    expect(folderKey("/", "darwin")).toBe("/");
  });
});

it("writes forward slashes on Windows only", () => {
  expect(toForwardSlashes("src\\a.ts", "win32")).toBe("src/a.ts");
  expect(toForwardSlashes("odd\\name", "darwin")).toBe("odd\\name");
});

describe("safeFileName", () => {
  it.each([
    ["nul.txt", "_nul.txt"],
    ["CON", "_CON"],
    ["com1.tar.gz", "_com1.tar.gz"],
    ["aux .md", "_aux .md"],
    ["CONIN$", "_CONIN$"],
    ["conout$.txt", "_conout$.txt"],
    ["com10", "com10"],
    ["console.log", "console.log"],
    ["a. .", "a"],
    ["..", "_"],
    ["", "_"],
    ['a<b>:"c|?*\u0007.md', "a_b___c____.md"],
    ["한글 메모.md", "한글 메모.md"],
  ])("win32: %j becomes %j", (name, expected) => {
    expect(safeFileName(name, "win32")).toBe(expected);
  });

  it("returns every name unchanged on POSIX", () => {
    for (const name of ["nul", "a.", "a:b?", "x "]) expect(safeFileName(name, "darwin")).toBe(name);
  });
});

describe("resolveBelow", () => {
  it("joins a listed path to a Windows root and refuses what leaves it, in either separator", () => {
    const resolve = (relativePath: string, root = "C:\\work\\repo") => resolveBelow(root, relativePath, "win32");
    expect(resolve("src/a.ts")).toBe("C:\\work\\repo\\src\\a.ts");
    expect(resolve("src/../a.ts", "C:/work/repo")).toBe("C:\\work\\repo\\a.ts");
    expect(resolve("a.ts", "C:\\")).toBe("C:\\a.ts");
    for (const outside of ["", ".", "..", "../x", "a\\..\\..\\x", "..\\repo2\\x", "C:\\Windows\\win.ini", "D:x", "a.ts::$DATA", "a.ts:hidden"]) {
      expect(resolve(outside), outside).toBeUndefined();
    }
  });

  it("takes a backslash and a colon as parts of a name on POSIX", () => {
    expect(resolveBelow("/work/repo", "a\\..\\b:c", "darwin")).toBe("/work/repo/a\\..\\b:c");
    expect(resolveBelow("/work/repo", "../repo2/x", "darwin")).toBeUndefined();
  });
});
