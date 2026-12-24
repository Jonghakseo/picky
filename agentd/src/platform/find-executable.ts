/**
 * Finds programs the way the platform's shell does. On Windows a program's name has an extension from `PATHEXT` (`gh` is `gh.exe`, `npm`
 * is `npm.cmd`) and a file has no execute bit. Of that list only programs and batch files count: a `.js` or `.vbs` in it belongs to the
 * Windows Script Host, which is not what a caller means by `tool`, and Node cannot start it. On POSIX the name is the file and a mode bit marks it.
 *
 * Unlike Windows itself this never looks in the current folder for a bare name, nor in a relative folder on `PATH`, so a project cannot supply the `git` Picky runs. A
 * `.cmd` or `.bat` that is found here can only be started through `platform/spawn.ts`.
 */
import { statSync } from "node:fs";
import { environmentValue, pathOf, splitPathList } from "./env.js";
import { pathFor } from "./paths.js";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const STARTABLE_EXTENSIONS: ReadonlySet<string> = new Set([".com", ".exe", ".bat", ".cmd"]);

export interface ExecutableRules {
  platform?: NodeJS.Platform;
  /** Where `PATHEXT` is read. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export interface FindExecutableOptions extends ExecutableRules {
  /** The `PATH` value to search. Default: the one in `env`. */
  pathValue?: string | undefined;
  /** What a relative path with a folder in it (`bin/tool`) is relative to. Default: the process's folder. */
  cwd?: string;
  /** Replaces the look at the disk. Default: `isExecutableFile`. */
  isExecutable?: (file: string) => boolean;
}

function executableExtensions(rules: ExecutableRules): string[] {
  const value = environmentValue(rules.env ?? process.env, "PATHEXT", rules.platform)?.trim() || DEFAULT_PATHEXT;
  return value.split(";").map((extension) => extension.trim().toLowerCase()).filter((extension) => STARTABLE_EXTENSIONS.has(extension));
}

/**
 * The file names (or paths, given a path) a program may have, in the order to try them: only `name` on POSIX. On Windows `name` with
 * each `PATHEXT` extension, after `name` itself when it already has one. A file without an extension is not a program there: npm
 * puts a shell script `pi` beside `pi.cmd`.
 */
export function executableNames(name: string, rules: ExecutableRules = {}): string[] {
  const platform = rules.platform ?? process.platform;
  if (platform !== "win32") return [name];
  const extensions = executableExtensions({ ...rules, platform });
  const withExtension = extensions.map((extension) => `${name}${extension}`);
  return extensions.includes(pathFor(platform).extname(name).toLowerCase()) ? [name, ...withExtension] : withExtension;
}

/** A regular file (links followed) with an execute bit; on Windows, a program or batch file whose extension is in `PATHEXT`. */
export function isExecutableFile(file: string, rules: ExecutableRules = {}): boolean {
  const platform = rules.platform ?? process.platform;
  try {
    const info = statSync(file);
    if (!info.isFile()) return false;
    if (platform !== "win32") return (info.mode & 0o111) !== 0;
    return executableExtensions({ ...rules, platform }).includes(pathFor(platform).extname(file).toLowerCase());
  } catch {
    return false;
  }
}

/** The first match for a bare name on `PATH`, or for a path the file it names; undefined when there is none. */
export function findExecutable(name: string, options: FindExecutableOptions = {}): string | undefined {
  if (name === "") return undefined;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const flavor = pathFor(platform);
  const isExecutable = options.isExecutable ?? ((file: string) => isExecutableFile(file, { platform, env }));
  const names = executableNames(name, { platform, env });
  if (name.includes("/") || (platform === "win32" && name.includes("\\"))) {
    return names.map((candidate) => flavor.resolve(options.cwd ?? process.cwd(), candidate)).find(isExecutable);
  }
  for (const directory of splitPathList(options.pathValue ?? pathOf(env, platform), platform)) {
    if (platform === "win32" && !flavor.isAbsolute(directory)) continue;
    const found = names.map((candidate) => flavor.join(directory, candidate)).find(isExecutable);
    if (found !== undefined) return found;
  }
  return undefined;
}
