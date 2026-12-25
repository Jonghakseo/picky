import { describe, expect, it } from "vitest";
import { displayPath, fileName, homeRelative, normalizedPath, openablePath, parentFolder, resolveFolder } from "./paths";

const MAC = { home: "/Users/kim", cwd: "/work/app" };
const WINDOWS = { home: "C:\\Users\\kim", cwd: "D:\\work\\app" };

describe("paths on a Mac", () => {
  // parity: P08-028, P08-020, P21-214
  it("are written from the session's folder, then from the home folder", () => {
    expect(displayPath("/work/app/src/a.ts", MAC)).toBe("src/a.ts");
    expect(displayPath("/work/app2/a.ts", MAC)).toBe("/work/app2/a.ts");
    expect(displayPath("/Users/kim/notes/a.md", MAC)).toBe("~/notes/a.md");
    expect(homeRelative("/Users/kim", MAC)).toBe("~");
    expect(homeRelative("/Users/kimberly/a", MAC)).toBe("/Users/kimberly/a");
    expect(resolveFolder("agentd/../web", MAC)).toBe("/work/app/web");
    expect([resolveFolder("~/x", MAC), resolveFolder("$HOME/x", MAC), resolveFolder("/x", MAC)]).toEqual(["~/x", "$HOME/x", "/x"]);
  });

  // parity: P08-067
  it("open only when it is known where they start", () => {
    expect(openablePath("src/a.ts", MAC)).toBe("/work/app/src/a.ts");
    expect(openablePath("../a.ts", MAC)).toBe("/work/a.ts");
    expect(openablePath("~/a.ts", MAC)).toBe("/Users/kim/a.ts");
    expect(openablePath("src/a.ts", { home: "/Users/kim" })).toBeUndefined();
    expect(openablePath("src/a.ts", { ...MAC, cwd: "app" })).toBeUndefined();
    expect(openablePath("~other/a.ts", MAC)).toBeUndefined();
    expect(openablePath("", MAC)).toBeUndefined();
  });

  it("keep a backslash and a one-letter folder, which are ordinary names there", () => {
    expect(fileName("/work/app/a\\b.txt", MAC)).toBe("a\\b.txt");
    expect(openablePath("/c/Users/a.txt", MAC)).toBe("/c/Users/a.txt");
  });
});

describe("paths on Windows", () => {
  it("compare whatever slash and case they were written with", () => {
    for (const path of ["D:\\work\\app\\src\\a.ts", "d:/work/app/src/a.ts", "/d/work/app/src/a.ts", "D:\\Work\\App\\src\\a.ts"]) {
      expect(displayPath(path, WINDOWS).replaceAll("\\", "/")).toBe("src/a.ts");
      expect(openablePath(path, WINDOWS)?.toLowerCase()).toBe("d:\\work\\app\\src\\a.ts");
    }
    expect(displayPath("D:\\work\\app\\src\\a.ts", WINDOWS)).toBe("src\\a.ts");
    expect(displayPath("D:\\work\\app2\\a.ts", WINDOWS)).toBe("D:\\work\\app2\\a.ts");
  });

  // parity: P23-179
  it("shorten the home folder in every notation", () => {
    expect(homeRelative("C:\\Users\\kimberly\\a", WINDOWS)).toBe("C:\\Users\\kimberly\\a");
    expect(homeRelative("C:\\Users\\kim\\notes\\a.md", WINDOWS)).toBe("~\\notes\\a.md");
    expect(homeRelative("/c/Users/kim/notes", WINDOWS)).toBe("~/notes");
    expect(homeRelative("C:/Users/kim", WINDOWS)).toBe("~");
  });

  it("name files and folders of drives and shares", () => {
    expect([fileName("C:\\a\\b.txt"), parentFolder("C:\\a\\b.txt"), parentFolder("C:\\b.txt")]).toEqual(["b.txt", "C:\\a", "C:\\"]);
    expect([fileName("\\\\nas\\team\\회의록\\a.md"), parentFolder("\\\\nas\\team\\회의록\\a.md")]).toEqual(["a.md", "\\\\nas\\team\\회의록"]);
    expect(parentFolder("a.md", WINDOWS)).toBe("");
  });

  it("open in the system's own form", () => {
    expect(openablePath("src/a.ts", WINDOWS)).toBe("D:\\work\\app\\src\\a.ts");
    expect(openablePath("..\\..\\a.ts", WINDOWS)).toBe("D:\\a.ts");
    expect(openablePath("~/a.ts", WINDOWS)).toBe("C:\\Users\\kim\\a.ts");
    expect(openablePath("\\\\nas\\team\\a.ts", WINDOWS)).toBe("\\\\nas\\team\\a.ts");
    expect(openablePath("//nas/team/x/../a.ts", WINDOWS)).toBe("\\\\nas\\team\\a.ts");
    expect(normalizedPath("\\\\nas\\team\\..\\..", WINDOWS)).toBe("\\\\nas\\team");
    expect(resolveFolder("%TEMP%\\x", WINDOWS)).toBe("%TEMP%\\x");
    expect(resolveFolder("agentd", WINDOWS)).toBe("D:\\work\\app\\agentd");
  });
});
