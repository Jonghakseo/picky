/** The POSIX shell a Pi session runs commands in: `/bin/sh` stands in for it on a Mac, and on Windows it is the bash of Git for Windows. */
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { findExecutable } from "../../platform/find-executable.js";

export function posixShell(): string {
  if (process.platform !== "win32") return "/bin/sh";
  const git = findExecutable("git");
  // git.exe is in `cmd` or `mingw64\bin`; System32 has a bash.exe too, which is WSL.
  const candidates = [
    ...(git ? [join(dirname(git), "..", "bin", "bash.exe"), join(dirname(git), "..", "..", "bin", "bash.exe")] : []),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("These tests need Git for Windows (bash.exe)");
  return found;
}

/** A PATH with the shell's own programs only, so that no program installed on this machine answers for a test. */
export function systemPath(): string {
  return process.platform === "win32" ? dirname(posixShell()) : ["/usr/bin", "/bin"].join(delimiter);
}
