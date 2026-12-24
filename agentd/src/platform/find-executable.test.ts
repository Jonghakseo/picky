import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findExecutable, isExecutableFile } from "./find-executable.js";

describe("findExecutable on Windows", () => {
  const find = (name: string, files: string[], env: NodeJS.ProcessEnv = { Path: "C:\\a;C:\\b", PATHEXT: ".COM;.EXE;.BAT;.CMD" }) =>
    findExecutable(name, { platform: "win32", env, cwd: "C:\\work", isExecutable: (file) => files.includes(file) });

  it("adds the PATHEXT extensions, in their order, folder by folder", () => {
    expect(find("gh", ["C:\\b\\gh.exe"])).toBe("C:\\b\\gh.exe");
    expect(find("npm", ["C:\\a\\npm.cmd", "C:\\b\\npm.exe"])).toBe("C:\\a\\npm.cmd");
    expect(find("npm", ["C:\\a\\npm.cmd", "C:\\a\\npm.exe"])).toBe("C:\\a\\npm.exe");
  });

  it("passes over a file without an extension", () => {
    expect(find("pi", ["C:\\a\\pi", "C:\\b\\pi.cmd"])).toBe("C:\\b\\pi.cmd");
  });

  it("takes a name that has its extension, and one that only looks like it", () => {
    expect(find("gh.EXE", ["C:\\a\\gh.EXE"])).toBe("C:\\a\\gh.EXE");
    expect(find("python3.12", ["C:\\a\\python3.12.exe"])).toBe("C:\\a\\python3.12.exe");
  });

  it("resolves a path instead of searching", () => {
    expect(find("C:\\tools\\gh", ["C:\\tools\\gh.exe"])).toBe("C:\\tools\\gh.exe");
    expect(find(".\\gh", ["C:\\work\\gh.exe", "C:\\a\\gh.exe"])).toBe("C:\\work\\gh.exe");
  });

  it("does not look in the current folder for a bare name", () => {
    expect(find("git", ["C:\\work\\git.exe"])).toBeUndefined();
  });

  it("does not look in a relative folder on PATH either", () => {
    expect(find("git", ["git.exe", "bin\\git.exe", "C:\\b\\git.exe"], { Path: ".;bin;C:\\b" })).toBe("C:\\b\\git.exe");
  });

  it("passes over the script types PATHEXT lists, which Node cannot start", () => {
    const env = { Path: "C:\\a;C:\\b", PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS;.MSC" };
    expect(find("tool", ["C:\\a\\tool.js", "C:\\b\\tool.cmd"], env)).toBe("C:\\b\\tool.cmd");
    expect(find("C:\\a\\tool.js", ["C:\\a\\tool.js"], env)).toBeUndefined();
  });

  it("works without PATHEXT and finds nothing without PATH", () => {
    expect(find("gh", ["C:\\a\\gh.exe"], { Path: "C:\\a" })).toBe("C:\\a\\gh.exe");
    expect(find("gh", ["C:\\a\\gh.exe"], {})).toBeUndefined();
  });
});

describe("files on this disk", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "picky-find-executable-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("knows a Windows program by its extension", () => {
    for (const name of ["gh.exe", "notes.txt", "gh"]) writeFileSync(join(root, name), "");
    mkdirSync(join(root, "folder.exe"));
    const rules = { platform: "win32", env: {} } as const;
    expect(["gh.exe", "notes.txt", "gh", "folder.exe", "missing.exe"].filter((name) => isExecutableFile(join(root, name), rules))).toEqual(["gh.exe"]);
  });

  it.skipIf(process.platform === "win32")("finds the first file with an execute bit on POSIX", () => {
    for (const folder of ["one", "two"]) {
      mkdirSync(join(root, folder));
      writeFileSync(join(root, folder, "tool"), "");
    }
    chmodSync(join(root, "two", "tool"), 0o755);
    expect(findExecutable("tool", { pathValue: `${join(root, "one")}:${join(root, "two")}` })).toBe(join(root, "two", "tool"));
    expect(findExecutable("two/tool", { cwd: root })).toBe(join(root, "two", "tool"));
    expect(findExecutable("absent", { pathValue: root })).toBeUndefined();
  });
});
