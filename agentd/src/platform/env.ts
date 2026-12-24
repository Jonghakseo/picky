/**
 * Environment objects whose keys may differ only in case (Windows).
 *
 * Windows variable names ignore case, but only the real `process.env` of the main thread behaves that way in Node. A spread copy, and
 * `process.env` inside a worker, is a plain object where the `Path` Windows sets and a `PATH` written later are two keys; a reader of
 * `.PATH` then sees nothing, or a child gets the wrong one. So:
 *
 * - copy an environment with `copyEnvironment`, not with a bare spread;
 * - read `PATH` with `pathOf` and write it with `withPath` (a copy) or `setPath` (in place), never through `.PATH`;
 * - set or remove another variable that may be spelled differently with `setEnvironmentValue`;
 * - take a `PATH` value apart and put it together with `splitPathList` and `joinPathList`.
 *
 * On Windows the one key these leave behind is spelled `PATH`: Windows accepts any case, and code that is not ours (a dependency, an
 * extension) reads `.PATH`. On POSIX every function is the plain operation it replaces.
 */
import { folderKey } from "./paths.js";

const PATH_KEY = "PATH";

/** A plain copy. On Windows, keys that differ only in case become one: the last value wins, under the first spelling (`PATH` for the path). */
export function copyEnvironment(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== "win32") return { ...env };
  const entries = new Map<string, { key: string; value: string | undefined }>();
  for (const [key, value] of Object.entries(env)) {
    const id = key.toUpperCase();
    entries.set(id, { key: id === PATH_KEY ? PATH_KEY : (entries.get(id)?.key ?? key), value });
  }
  const copy: NodeJS.ProcessEnv = {};
  for (const { key, value } of entries.values()) if (value !== undefined) copy[key] = value;
  return copy;
}

/** The value of any variable, whatever the case of its key on Windows. Of two spellings the last one wins, as in `copyEnvironment`. */
export function environmentValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return env[name];
  const id = name.toUpperCase();
  const key = Object.keys(env).filter((candidate) => candidate.toUpperCase() === id).at(-1);
  return key === undefined ? undefined : env[key];
}

export function pathOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  return environmentValue(env, PATH_KEY, platform);
}

/** A copy whose only path key is `PATH`, set to `value`. */
export function withPath(env: NodeJS.ProcessEnv, value: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const copy = copyEnvironment(env, platform);
  copy[PATH_KEY] = value;
  return copy;
}

/** Sets the path of `env` itself (`process.env`, or a copy being built) and removes every other spelling of the key. */
export function setPath(env: NodeJS.ProcessEnv, value: string, platform: NodeJS.Platform = process.platform): void {
  setEnvironmentValue(env, PATH_KEY, value, platform);
}

/** Sets a variable of `env` itself, or removes it when the value is undefined. On Windows every other spelling of the name goes too. */
export function setEnvironmentValue(env: NodeJS.ProcessEnv, name: string, value: string | undefined, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") {
    const id = name.toUpperCase();
    for (const key of Object.keys(env)) if (key !== name && key.toUpperCase() === id) Reflect.deleteProperty(env, key);
  }
  if (value === undefined) Reflect.deleteProperty(env, name);
  else env[name] = value;
}

export function pathListDelimiter(platform: NodeJS.Platform = process.platform): ";" | ":" {
  return platform === "win32" ? ";" : ":";
}

/** The folders of a `PATH` value, without empty entries. Windows allows an entry in quotes, which may then hold a `;`; the quotes are removed. */
export function splitPathList(value: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
  if (!value) return [];
  const entries = platform === "win32" ? (value.match(/(?:"[^"]*"?|[^;"])+/g) ?? []).map((entry) => entry.replaceAll('"', "")) : value.split(":");
  return entries.filter((entry) => entry !== "");
}

/** The inverse of `splitPathList`. */
export function joinPathList(entries: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const written = platform === "win32" ? entries.map((entry) => (entry.includes(";") ? `"${entry}"` : entry)) : entries;
  return written.join(pathListDelimiter(platform));
}

/** Whether the list already names the folder: the same text on POSIX, the same folder in any spelling on Windows. */
export function pathListIncludes(entries: readonly string[], directory: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return entries.includes(directory);
  const key = folderKey(directory, platform);
  return entries.some((entry) => folderKey(entry, platform) === key);
}

const POSIX_PROGRAM_KEYS = ["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "SHELL"] as const;
const WINDOWS_PROGRAM_KEYS = [
  "PATH", "PATHEXT", "ComSpec", "SystemRoot", "SystemDrive", "windir", "USERPROFILE", "USERNAME", "HOME", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "TEMP", "TMP", "LANG", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
] as const;

/** Only the variables a command-line program that is not ours needs to run. Everything else, a token above all, stays out. */
export function programEnvironment(base: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of platform === "win32" ? WINDOWS_PROGRAM_KEYS : POSIX_PROGRAM_KEYS) {
    const value = environmentValue(base, key, platform);
    if (value !== undefined) env[key] = value;
  }
  return env;
}
