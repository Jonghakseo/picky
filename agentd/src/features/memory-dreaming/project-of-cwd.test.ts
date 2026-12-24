import { describe, expect, it } from "vitest";
import { memoryProjectIdOfCwd } from "./project-of-cwd.js";

const noGit = async () => null;

describe("the memory project of a folder without git", () => {
  it("is the same for every spelling of the drive and the separators on Windows, and the one the extension gives the usual spelling", async () => {
    const id = (cwd: string) => memoryProjectIdOfCwd(cwd, noGit, "win32");
    // sha256 of `C:\work\notes`, as the Memory Layer extension hashes its working folder.
    expect(await id("C:\\work\\notes")).toBe("local-66dcb43f");
    for (const spelling of ["c:\\work\\notes", "C:/work/notes/", "/c/work/notes"]) expect(await id(spelling)).toBe(await id("C:\\work\\notes"));
  });

  it("hashes the folder exactly as given on macOS", async () => {
    expect(await memoryProjectIdOfCwd("/work/notes/", noGit, "darwin")).not.toBe(await memoryProjectIdOfCwd("/work/notes", noGit, "darwin"));
  });
});
