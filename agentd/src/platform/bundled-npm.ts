/**
 * The npm that comes with a Windows Node, as `[node.exe, npm-cli.js]`. There npm lies beside `node.exe` (`node_modules\npm`), not in
 * `../lib/node_modules` as on POSIX (`domain/npm-command.ts`), and the `npm` on PATH is `npm.cmd`, which runs under cmd.exe. Starting
 * the script with our own Node keeps the arguments as they are and leaves no shell between Picky and npm (audit items PK-03, PK-04).
 *
 * The npm beside the running Node comes first, then the one the user's `npm.cmd` would start. Undefined on POSIX and when neither is there.
 */
import { existsSync } from "node:fs";
import { findExecutable } from "./find-executable.js";
import { pathFor } from "./paths.js";

export interface WindowsNpmOptions {
  platform?: NodeJS.Platform;
  fileExists?: (file: string) => boolean;
  /** Where `npm.cmd` is, when it is on PATH. */
  npmOnPath?: () => string | undefined;
}

export function windowsNpmCommand(execPath: string, options: WindowsNpmOptions = {}): string[] | undefined {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return undefined;
  const { dirname, join } = pathFor(platform);
  const fileExists = options.fileExists ?? existsSync;
  const cliBeside = (program: string): string => join(dirname(program), "node_modules", "npm", "bin", "npm-cli.js");
  const bundled = cliBeside(execPath);
  if (fileExists(bundled)) return [execPath, bundled];
  const installed = (options.npmOnPath ?? (() => findExecutable("npm", { platform })))();
  if (installed === undefined) return undefined;
  const cli = cliBeside(installed);
  return fileExists(cli) ? [execPath, cli] : undefined;
}
