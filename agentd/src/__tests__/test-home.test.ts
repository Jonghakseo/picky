import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isolateTestHome, stubHome } from "./test-home.js";

afterEach(() => vi.unstubAllEnvs());

describe("the home folder of a test", () => {
  it("is where os.homedir() points after stubHome", () => {
    const dir = join("/", "stub", "home");
    stubHome(dir);
    expect(homedir()).toBe(dir);
  });

  it("covers the Windows profile variables", () => {
    stubHome("/stub", "win32");
    expect(process.env).toMatchObject({ HOME: "/stub", USERPROFILE: "/stub", APPDATA: join("/stub", "AppData", "Roaming"), LOCALAPPDATA: join("/stub", "AppData", "Local") });
  });

  it("replaces the real profile on Windows before a test runs, and nothing on POSIX", () => {
    const env: NodeJS.ProcessEnv = { USERPROFILE: "C:\\Users\\real", APPDATA: "C:\\Users\\real\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\real\\AppData\\Local" };
    const home = isolateTestHome(env, "win32")!;
    try {
      expect(Object.values(env).filter((value) => !value?.startsWith(home))).toEqual([]);
      expect(existsSync(env.LOCALAPPDATA!)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    const posix: NodeJS.ProcessEnv = { HOME: "/home/real" };
    expect(isolateTestHome(posix, "darwin")).toBeUndefined();
    expect(posix).toEqual({ HOME: "/home/real" });
  });
});
