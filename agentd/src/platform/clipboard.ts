/**
 * The system clipboard, for a daemon that has no app to copy for it (a background Host's daemons, docs/host-background-mode.md). macOS
 * writes it with `pbcopy`, which works from any process in the user's login session, the LaunchAgent's included.
 *
 * Windows writes it from Windows PowerShell with the text as UTF-8 on stdin. Not with `clip.exe`: it guesses the encoding of what it
 * reads, so without a byte order mark a short Korean or Chinese text arrives as nothing or as other letters, and with one the mark
 * becomes part of the copied text (both seen on Windows 11, build 26300). PowerShell needs up to a second, so copies wait in a row.
 *
 * Other platforms have no adapter yet: `createClipboardWriter` answers undefined and the copy is only noted in the log.
 */
import { windowsPowerShellCommand } from "./powershell.js";
import { spawn } from "./spawn.js";

export type ClipboardWriter = (text: string) => void;

export interface ClipboardWriterOptions {
  platform?: NodeJS.Platform;
  /** Reports a copy that did not reach the clipboard. */
  onError?: (error: Error) => void;
  /** The process starter; tests pass a fake. */
  spawnProcess?: typeof spawn;
}

/** `SetText` refuses an empty text, so that one clears the clipboard. PowerShell's own console encoding is not involved: it reads bytes. */
const WINDOWS_COPY_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$bytes = New-Object IO.MemoryStream",
  "[Console]::OpenStandardInput().CopyTo($bytes)",
  "$text = [Text.Encoding]::UTF8.GetString($bytes.ToArray())",
  // Tried again for a second while another program has the clipboard open; `$true` keeps the text after this process ends.
  "if ($text -eq '') { [Windows.Forms.Clipboard]::Clear() } else { [Windows.Forms.Clipboard]::SetDataObject($text, $true, 10, 100) }",
].join("; ");

interface CopyProgram { name: string; command: string; args: string[]; env?: NodeJS.ProcessEnv }

function copyProgram(platform: NodeJS.Platform): CopyProgram | undefined {
  if (platform === "darwin") return { name: "pbcopy", command: "/usr/bin/pbcopy", args: [] };
  if (platform === "win32") return { name: "The clipboard script", ...windowsPowerShellCommand(WINDOWS_COPY_SCRIPT) };
  return undefined;
}

export function createClipboardWriter(options: ClipboardWriterOptions = {}): ClipboardWriter | undefined {
  const program = copyProgram(options.platform ?? process.platform);
  if (!program) return undefined;
  const start = options.spawnProcess ?? spawn;
  // One copy at a time, in the order asked: two processes at once could leave the earlier text on the clipboard.
  let previous: Promise<void> = Promise.resolve();
  return (text) => {
    previous = previous.then(() => new Promise<void>((done) => {
      try {
        // The text goes on stdin, never in argv.
        const child = start(program.command, program.args, { stdio: ["pipe", "ignore", "ignore"], ...(program.env ? { env: program.env } : {}) });
        child.once("error", (error) => { options.onError?.(error); done(); });
        child.once("exit", (code) => { if (code !== 0) options.onError?.(new Error(`${program.name} exited with ${String(code)}`)); done(); });
        child.stdin?.on("error", () => {});
        child.stdin?.end(text, "utf8");
      } catch (error) {
        options.onError?.(error instanceof Error ? error : new Error(String(error)));
        done();
      }
    }));
  };
}
