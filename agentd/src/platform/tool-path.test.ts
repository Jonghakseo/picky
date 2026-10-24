import { describe, expect, it } from "vitest";
import { extraToolDirectories } from "./tool-path.js";

describe("extraToolDirectories", () => {
  it("keeps the directories the macOS app appends for gh today, Homebrew first", () => {
    expect(extraToolDirectories("darwin")).toEqual(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
  });

  it("names no Homebrew folder elsewhere", () => {
    expect(extraToolDirectories("linux")).toEqual(["/usr/local/bin", "/usr/bin", "/bin"]);
    expect(extraToolDirectories("win32")).toEqual([]);
  });
});
