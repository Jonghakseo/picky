/**
 * The shell Picky itself runs a command line with. POSIX has one in a fixed place. Windows has none that reads the agent's commands:
 * they are written for bash, so the caller asks the Pi SDK for the bash it gives the agent's own shell tool (Git Bash, or the user's
 * `shellPath`). This folder does not import the SDK, so undefined stands for "ask the SDK".
 */
import { existsSync } from "node:fs";

export function fixedCommandShell(platform: NodeJS.Platform = process.platform, exists: (file: string) => boolean = existsSync): string | undefined {
  if (platform === "win32") return undefined;
  return exists("/bin/bash") ? "/bin/bash" : "/bin/sh";
}
