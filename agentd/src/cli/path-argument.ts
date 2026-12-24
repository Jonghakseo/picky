import path from "node:path";
import { msysPath } from "../platform/node-launcher.js";
import { expandHome, pathFor } from "../platform/paths.js";

export interface PathArgumentRules {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/**
 * A file or folder named on the command line, as the system can open it. On Windows some shells leave work to the program: cmd.exe and
 * PowerShell pass `~\x` on, and Git Bash's `/c/x` and `/tmp/x` arrive as written, because the `picky` launcher turns the translation
 * off (`platform/node-launcher.ts`). On POSIX the shell did all of that, and the value is returned unchanged.
 */
export function nativePathArgument(value: string, rules: PathArgumentRules = {}): string {
  const platform = rules.platform ?? process.platform;
  return platform === "win32" ? expandHome(msysPath(value, rules.env, platform), rules.home, platform) : value;
}

/** `nativePathArgument`, made absolute against `cwd`. */
export function resolvePathArgument(cwd: string, value: string, rules: PathArgumentRules = {}): string {
  const native = nativePathArgument(value, rules);
  return (rules.platform === undefined ? path : pathFor(rules.platform)).resolve(cwd, native);
}

/** `resolvePathArgument`, except that on POSIX an absolute path goes on exactly as it was written. */
export function absolutePathArgument(cwd: string, value: string, rules: PathArgumentRules = {}): string {
  const windows = (rules.platform ?? process.platform) === "win32";
  return !windows && path.isAbsolute(value) ? value : resolvePathArgument(cwd, value, rules);
}
