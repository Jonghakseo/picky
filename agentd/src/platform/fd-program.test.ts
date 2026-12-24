import { describe, expect, it } from "vitest";
import { fdCandidates } from "./fd-program.js";

describe("fdCandidates", () => {
  it("names Pi's own copy first, then the usual folders on macOS", () => {
    expect(fdCandidates("/Users/me", { platform: "darwin" })).toEqual(["/Users/me/.pi/agent/bin/fd", "/opt/homebrew/bin/fd", "/usr/local/bin/fd", "/usr/bin/fd"]);
  });

  it("looks for a Windows program, in Pi's folder and on PATH", () => {
    const candidates = fdCandidates("C:\\Users\\me", { platform: "win32", env: { Path: "C:\\tools", PATHEXT: ".EXE" }, isExecutable: (file) => file.toLowerCase() === "c:\\tools\\fd.exe" });
    expect(candidates[0]?.toLowerCase()).toBe("c:\\users\\me\\.pi\\agent\\bin\\fd.exe");
    expect(candidates.at(-1)?.toLowerCase()).toBe("c:\\tools\\fd.exe");
  });
});
