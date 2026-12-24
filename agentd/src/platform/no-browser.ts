import { windowsSystemProgram } from "./spawn.js";

/**
 * The value of a "browser" variable (`GH_BROWSER`) that makes a tool open nothing: the tool runs it with the address behind it.
 *
 * Windows has no `true`. There it is a quiet search for a file of that name, which finds none; that it fails only makes the tool say that no
 * browser opened. Not a `cmd` command: an `&` in the address would start another one. The variable is split the way a shell does, where a
 * backslash is an escape, so the path is written with `/`.
 */
export function noBrowserCommand(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  return platform === "win32" ? `${windowsSystemProgram("where.exe", env).replaceAll("\\", "/")} /q` : "true";
}
