import { describe, expect, it } from "vitest";
import { fixedCommandShell } from "./command-shell.js";

describe("fixedCommandShell", () => {
  it("is bash where the system has it, sh elsewhere on POSIX, and left to the SDK on Windows", () => {
    expect(fixedCommandShell("darwin", () => true)).toBe("/bin/bash");
    expect(fixedCommandShell("linux", () => false)).toBe("/bin/sh");
    expect(fixedCommandShell("win32", () => true)).toBeUndefined();
  });
});
