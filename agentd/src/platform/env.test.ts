import { describe, expect, it } from "vitest";
import { copyEnvironment, environmentValue, joinPathList, pathListIncludes, pathOf, programEnvironment, setEnvironmentValue, setPath, splitPathList, withPath } from "./env.js";

describe("environments on Windows", () => {
  it("reads PATH whatever its spelling, the last one of two", () => {
    expect(pathOf({ Path: "C:\\git" }, "win32")).toBe("C:\\git");
    expect(pathOf({ Path: "C:\\old", PATH: "C:\\new" }, "win32")).toBe("C:\\new");
    expect(pathOf({}, "win32")).toBeUndefined();
    expect(environmentValue({ pathext: ".EXE" }, "PATHEXT", "win32")).toBe(".EXE");
  });

  it("copies without duplicates: the last value under the first spelling", () => {
    expect(copyEnvironment({ Path: "C:\\old", SystemRoot: "C:\\Windows", PATH: "C:\\new", SYSTEMROOT: "D:\\Windows" }, "win32"))
      .toEqual({ PATH: "C:\\new", SystemRoot: "D:\\Windows" });
  });

  it("lets a later undefined remove a variable, as it would for a child", () => {
    expect(copyEnvironment({ Gh_Token: "secret", GH_TOKEN: undefined }, "win32")).toEqual({});
  });

  it("sets one PATH, in a copy or in place", () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\old", TEMP: "C:\\t" };
    expect(withPath(env, "C:\\new", "win32")).toEqual({ PATH: "C:\\new", TEMP: "C:\\t" });
    expect(env).toEqual({ Path: "C:\\old", TEMP: "C:\\t" });
    setPath(env, "C:\\new", "win32");
    expect(env).toEqual({ PATH: "C:\\new", TEMP: "C:\\t" });
  });

  it("sets and removes a variable in every spelling", () => {
    const env: NodeJS.ProcessEnv = { gh_token: "a", Gh_Token: "b", TEMP: "C:\\t" };
    setEnvironmentValue(env, "GH_TOKEN", "c", "win32");
    expect(env).toEqual({ GH_TOKEN: "c", TEMP: "C:\\t" });
    setEnvironmentValue(env, "gh_token", undefined, "win32");
    expect(env).toEqual({ TEMP: "C:\\t" });
  });

  it("splits and joins a list whose entries hold a colon or a quoted semicolon", () => {
    const value = 'C:\\Git\\cmd;;"D:\\a;b";E:\\x';
    expect(splitPathList(value, "win32")).toEqual(["C:\\Git\\cmd", "D:\\a;b", "E:\\x"]);
    expect(joinPathList(["C:\\Git\\cmd", "D:\\a;b"], "win32")).toBe('C:\\Git\\cmd;"D:\\a;b"');
  });

  it("knows a listed folder in another spelling", () => {
    expect(pathListIncludes(["c:/git/CMD/"], "C:\\Git\\cmd", "win32")).toBe(true);
  });
});

describe("environments on POSIX", () => {
  it("treats Path and PATH as two variables", () => {
    const env = { Path: "a", PATH: "/bin" };
    expect(copyEnvironment(env, "darwin")).toEqual(env);
    expect(pathOf({ Path: "a" }, "linux")).toBeUndefined();
    expect(withPath(env, "/usr/bin", "darwin")).toEqual({ Path: "a", PATH: "/usr/bin" });
  });

  it("sets and removes only the exact name", () => {
    const env: NodeJS.ProcessEnv = { gh_token: "a", GH_TOKEN: "b" };
    setEnvironmentValue(env, "GH_TOKEN", undefined, "darwin");
    expect(env).toEqual({ gh_token: "a" });
  });

  it("splits on a colon and compares folders as text", () => {
    expect(splitPathList("/usr/bin::/bin", "darwin")).toEqual(["/usr/bin", "/bin"]);
    expect(splitPathList(undefined, "darwin")).toEqual([]);
    expect(joinPathList(["/a;b", "/bin"], "darwin")).toBe("/a;b:/bin");
    expect(pathListIncludes(["/usr/bin/"], "/usr/bin", "darwin")).toBe(false);
  });
});

describe("the environment of a program that is not ours", () => {
  it("has what the program needs on each system and never a token", () => {
    const base = { Path: "C:\\bin", APPDATA: "C:\\a", https_proxy: "http://proxy:3128", PICKY_AGENTD_TOKEN: "secret", HOME: "/h", USER: "me" };
    expect(programEnvironment(base, "win32")).toEqual({ PATH: "C:\\bin", APPDATA: "C:\\a", HTTPS_PROXY: "http://proxy:3128", HOME: "/h" });
    expect(programEnvironment({ ...base, PATH: "/bin" }, "darwin")).toEqual({ PATH: "/bin", HOME: "/h", USER: "me" });
  });
});
