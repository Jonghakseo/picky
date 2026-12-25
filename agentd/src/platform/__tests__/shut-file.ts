import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync } from "node:fs";
import { windowsPowerShellCommand } from "../powershell.js";

/**
 * Keeps a file from being read or written until the returned function is called, and answers with the error that gives: on Windows another
 * program has it open and shares it with nobody, as a virus scanner does; elsewhere its mode allows nothing.
 */
export async function shutFile(file: string): Promise<{ code: string; reopen: () => Promise<void> }> {
  if (process.platform !== "win32") {
    chmodSync(file, 0o000);
    return { code: "EACCES", reopen: async () => chmodSync(file, 0o600) };
  }
  const script = "$file = [IO.File]::Open($env:PICKY_TEST_SHUT_FILE, 'Open', 'ReadWrite', 'None'); 'shut'; [void][Console]::In.ReadLine(); $file.Dispose()";
  const { command, args, env } = windowsPowerShellCommand(script);
  const holder = spawn(command, args, { env: { ...(env ?? process.env), PICKY_TEST_SHUT_FILE: file }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  const ended = once(holder, "exit");
  await Promise.race([once(holder.stdout, "data"), ended.then(() => { throw new Error("the file could not be opened alone"); })]);
  return { code: "EBUSY", reopen: async () => { holder.stdin.end("\n"); await ended; } };
}
