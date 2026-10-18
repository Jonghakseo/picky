import { describe, expect, it } from "vitest";
import { defaultPickyAppSupportDir } from "./app-support-dir.js";

describe("defaultPickyAppSupportDir", () => {
  it("keeps the folder installed macOS builds already store their data in", () => {
    expect(defaultPickyAppSupportDir({ platform: "darwin", env: {}, homeDir: "/Users/me" }))
      .toBe("/Users/me/Library/Application Support/Picky");
  });

  it("ignores Linux and Windows folder variables on macOS", () => {
    expect(defaultPickyAppSupportDir({
      platform: "darwin",
      env: { XDG_DATA_HOME: "/xdg", LOCALAPPDATA: "C:\\Local" },
      homeDir: "/Users/me",
    })).toBe("/Users/me/Library/Application Support/Picky");
  });

  it("uses XDG_DATA_HOME on Linux and falls back to ~/.local/share", () => {
    expect(defaultPickyAppSupportDir({ platform: "linux", env: { XDG_DATA_HOME: "/data/me" }, homeDir: "/home/me" }))
      .toBe("/data/me/Picky");
    expect(defaultPickyAppSupportDir({ platform: "linux", env: {}, homeDir: "/home/me" }))
      .toBe("/home/me/.local/share/Picky");
  });

  it("ignores a relative or blank XDG_DATA_HOME, as the XDG spec requires", () => {
    for (const XDG_DATA_HOME of ["relative/data", "   "]) {
      expect(defaultPickyAppSupportDir({ platform: "linux", env: { XDG_DATA_HOME }, homeDir: "/home/me" }))
        .toBe("/home/me/.local/share/Picky");
    }
  });

  it("uses the machine-local LOCALAPPDATA folder on Windows", () => {
    expect(defaultPickyAppSupportDir({
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
      homeDir: "C:\\Users\\me",
    })).toBe("C:\\Users\\me\\AppData\\Local\\Picky");
    expect(defaultPickyAppSupportDir({ platform: "win32", env: {}, homeDir: "C:\\Users\\me" }))
      .toBe("C:\\Users\\me\\AppData\\Local\\Picky");
  });
});
