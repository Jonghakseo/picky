import { describe, expect, it } from "vitest";
import { extraToolDirectories } from "./tool-path.js";

describe("extraToolDirectories", () => {
  it("keeps the directories the macOS app appends for gh today, Homebrew first", () => {
    expect(extraToolDirectories("darwin")).toEqual(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
  });

  it("names no Homebrew folder elsewhere", () => {
    expect(extraToolDirectories("linux")).toEqual(["/usr/local/bin", "/usr/bin", "/bin"]);
  });

  it("names the Windows installers' folders that exist when it is asked", () => {
    const env = { PROGRAMFILES: "D:\\Program Files", LocalAppData: "C:\\Users\\me\\AppData\\Local", USERPROFILE: "C:\\Users\\me" };
    const installed = new Set(["D:\\Program Files\\Git\\cmd"]);
    const look = () => extraToolDirectories("win32", env, (folder) => installed.has(folder));
    expect(look()).toEqual(["D:\\Program Files\\Git\\cmd"]);
    installed.add("D:\\Program Files\\GitHub CLI").add("C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links").add("C:\\Users\\me\\scoop\\shims");
    expect(look()).toEqual([
      "D:\\Program Files\\GitHub CLI",
      "C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links",
      "C:\\Users\\me\\scoop\\shims",
      "D:\\Program Files\\Git\\cmd",
    ]);
    expect(extraToolDirectories("win32", {}, () => true)).toEqual([]);
  });
});
