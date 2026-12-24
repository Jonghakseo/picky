/**
 * What `picky telegram-connect` needs from the user's desktop session: the clipboard as text, and whether an app opens `tg://` links.
 * Both answer "nothing" where the system has no way that works from a background process.
 */
import { execFile, windowsSystemProgram } from "./spawn.js";

const TIMEOUT_MS = 10_000;
type Run = (command: string, args: string[]) => Promise<string>;

const run: Run = (command, args) => new Promise((resolve, reject) => {
  // Never the error itself: Node puts the output into it, and that is the clipboard.
  execFile(command, args, { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) => (error ? reject(new Error("The program failed.")) : resolve(stdout)));
});

/** The clipboard's text, or undefined when it holds none or cannot be read. */
export async function readClipboardText(platform: NodeJS.Platform = process.platform, runProgram: Run = run): Promise<string | undefined> {
  const program = platform === "darwin"
    ? { command: "/usr/bin/pbpaste", args: [] }
    : platform === "win32"
      ? { command: windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe"), args: ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw"] }
      : undefined;
  if (!program) return undefined;
  try {
    return (await runProgram(program.command, program.args)).replace(/^\uFEFF/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** Whether an installed app opens `tg://`. Asked before the owner link is handed out, so that it never lands in a browser tab instead. */
export async function telegramAppInstalled(platform: NodeJS.Platform = process.platform, runProgram: Run = run): Promise<boolean> {
  if (platform !== "win32") return false;
  try {
    await runProgram(windowsSystemProgram("reg.exe"), ["query", "HKCR\\tg", "/v", "URL Protocol"]);
    return true;
  } catch {
    return false;
  }
}
