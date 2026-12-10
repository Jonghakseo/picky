/**
 * The system clipboard, for a daemon that has no app to copy for it (a background Host's daemons, docs/host-background-mode.md). macOS
 * writes it with `pbcopy`, which works from any process in the user's login session, the LaunchAgent's included. Other platforms have no
 * adapter yet: `createClipboardWriter` answers undefined and the copy is only noted in the log.
 */
import { spawn } from "node:child_process";

export type ClipboardWriter = (text: string) => void;

export interface ClipboardWriterOptions {
  platform?: NodeJS.Platform;
  /** Reports a copy that did not reach the clipboard. */
  onError?: (error: Error) => void;
  /** The process starter; tests pass a fake. */
  spawnProcess?: typeof spawn;
}

export function createClipboardWriter(options: ClipboardWriterOptions = {}): ClipboardWriter | undefined {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") return undefined;
  const start = options.spawnProcess ?? spawn;
  // One copy at a time, in the order asked: two pbcopy processes at once could leave the earlier text on the clipboard.
  let previous: Promise<void> = Promise.resolve();
  return (text) => {
    previous = previous.then(() => new Promise<void>((done) => {
      try {
        // The text goes on stdin, never in argv.
        const child = start("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
        child.once("error", (error) => { options.onError?.(error); done(); });
        child.once("exit", (code) => { if (code !== 0) options.onError?.(new Error(`pbcopy exited with ${String(code)}`)); done(); });
        child.stdin?.on("error", () => {});
        child.stdin?.end(text, "utf8");
      } catch (error) {
        options.onError?.(error instanceof Error ? error : new Error(String(error)));
        done();
      }
    }));
  };
}
