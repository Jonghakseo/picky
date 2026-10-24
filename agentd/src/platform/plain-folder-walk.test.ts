import { describe, expect, it } from "vitest";
import { MACOS_PACKAGE_EXTENSIONS, parsePlainFolderWalk, plainFolderWalkCommand } from "./plain-folder-walk.js";

describe("plainFolderWalkCommand", () => {
  it("walks with the system find on macOS, by its absolute path", () => {
    const command = plainFolderWalkCommand(["node_modules", "build"], "darwin");
    expect(command?.executable).toBe("/usr/bin/find");
    expect(command?.args).toContain("+hidden");
    expect(command?.args).toContain("node_modules");
    expect(command?.args).toContain("*.app");
  });

  it("leaves the walk to the caller where the OS has no hidden flag or packages", () => {
    expect(plainFolderWalkCommand(["build"], "linux")).toBeUndefined();
    expect(plainFolderWalkCommand(["build"], "win32")).toBeUndefined();
  });

  it("does not list folders measured not to be packages", () => {
    for (const extension of ["framework", "xcassets", "xcframework", "lproj", "momd", "usdz", "scnassets", "webarchive", "pdf"]) {
      expect(MACOS_PACKAGE_EXTENSIONS).not.toContain(extension);
    }
  });
});

describe("parsePlainFolderWalk", () => {
  it("reads NUL-separated paths relative to the folder and keeps names with spaces and non-ASCII characters", () => {
    const output = Buffer.from("./a.txt\0./sub dir/\u00dcn\u00ef.txt\0");
    expect(parsePlainFolderWalk(output)).toEqual(["a.txt", "sub dir/\u00dcn\u00ef.txt"]);
  });

  it("drops a path that the output cap cut in the middle", () => {
    expect(parsePlainFolderWalk(Buffer.from("./a.txt\0./b.t"))).toEqual(["a.txt"]);
  });

  it("reads an empty output as no files", () => {
    expect(parsePlainFolderWalk(new Uint8Array(0))).toEqual([]);
  });
});
