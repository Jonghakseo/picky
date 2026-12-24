import { describe, expect, it } from "vitest";
import { gitPsProgram, parseGitShellProcesses, psProgramOfShell, startedByGitShells } from "./git-shell-processes.js";

const TABLE = [
  "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND",
  "     1201       1    1201       5584  ?         197609 21:59:01 /usr/bin/sh",
  "     1202    1201    1201       7392  ?         197609 21:59:01 /usr/bin/sleep",
  "S    1203    1202    1203       7400  ?         197609 21:59:01 /usr/bin/sh",
  "     1300       1    1300       9000  pty0      197609 20:00:00 /usr/bin/bash",
  "     1301    1300    1301       9001  pty0      197609 20:00:00 /usr/bin/ps",
  "",
].join("\n");

describe("what Git's shell started", () => {
  it("is found through MSYS's own parents, without the user's other shells", () => {
    expect(startedByGitShells(parseGitShellProcesses(TABLE), new Set([5584, 4000]))).toEqual([7392, 7400]);
  });

  it("is nothing when no shell was in the tree", () => {
    expect(startedByGitShells(parseGitShellProcesses(TABLE), new Set([4000]))).toEqual([]);
    expect(parseGitShellProcesses("sh: ps: command not found\n")).toEqual([]);
  });
});

describe("psProgramOfShell", () => {
  it("is the one of the same installation, for the launcher and the shell itself, and none for a shell without one", () => {
    const exists = (file: string) => file === "D:\\Git\\usr\\bin\\ps.exe";
    expect(psProgramOfShell("D:\\Git\\bin\\bash.exe", exists)).toBe("D:\\Git\\usr\\bin\\ps.exe");
    expect(psProgramOfShell("D:\\Git\\usr\\bin\\bash.exe", exists)).toBe("D:\\Git\\usr\\bin\\ps.exe");
    expect(psProgramOfShell("C:\\Program Files\\PowerShell\\7\\pwsh.exe", exists)).toBeUndefined();
  });
});

describe("gitPsProgram", () => {
  it.each(["cmd", "bin", "mingw64\\bin", "clangarm64\\bin"])("belongs to the git found in %s", (folder) => {
    const files = new Set([`D:\\Git\\${folder}\\git.exe`, "D:\\Git\\usr\\bin\\ps.exe", "C:\\Program Files\\Git\\usr\\bin\\ps.exe"]);
    expect(gitPsProgram({ Path: `C:\\Windows;D:\\Git\\${folder}`, PATHEXT: ".EXE", ProgramFiles: "C:\\Program Files" }, (file) => files.has(file))).toBe("D:\\Git\\usr\\bin\\ps.exe");
  });

  it("is missing with a Git that has none", () => {
    expect(gitPsProgram({ Path: "D:\\MinGit\\cmd", PATHEXT: ".EXE" }, (file) => file === "D:\\MinGit\\cmd\\git.exe")).toBeUndefined();
  });
});
