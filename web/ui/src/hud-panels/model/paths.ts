/**
 * Paths a tool call names, on a Mac and on Windows. The Mac's rules (PickyToolCallCard "Paths", PickyToolHistoryFilePathPolicy,
 * PickyHomeRelativePath) know "/" and "~" only. Here a drive (`C:\a`, `C:/a`), a UNC share (`\\server\share`) and Git Bash's
 * `/c/a` are absolute too, and folders compare without regard to case or to which slash was written.
 *
 * What a path is shown as stays the way it was written; only what is opened is turned into the system's own form.
 */

export interface PathPlace {
  /** The user's home folder, for `~`. */
  home?: string | undefined;
  /** The session's folder, which relative paths are written from. */
  cwd?: string | undefined;
}

const DRIVE = /^[A-Za-z]:(?:[\\/]|$)/;
const UNC = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/;
const GIT_BASH_DRIVE = /^\/([A-Za-z])(?=\/|$)/;

const isWindowsPath = (path: string | undefined): boolean => path !== undefined && (DRIVE.test(path) || path.startsWith("\\\\"));

/** A folder is only on Windows when the user's or the session's is: `/c/a` is an ordinary folder on a Mac. */
export const isWindowsPlace = (place: PathPlace): boolean => isWindowsPath(place.home) || isWindowsPath(place.cwd);

const usesBackslash = (path: string, place: PathPlace): boolean => isWindowsPath(path) || isWindowsPlace(place);

export function isAbsolutePath(path: string, place: PathPlace = {}): boolean {
  return path.startsWith("/") || isWindowsPath(path) || (isWindowsPlace(place) && UNC.test(path));
}

function lastSeparator(path: string, backslash: boolean): number {
  return backslash ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) : path.lastIndexOf("/");
}

function withoutTrailing(path: string, backslash: boolean): string {
  const trimmed = path.replace(backslash ? /[\\/]+$/ : /\/+$/, "");
  return trimmed === "" ? path.slice(0, 1) : trimmed;
}

/** The last component (`NSString.lastPathComponent`). */
export function fileName(path: string, place: PathPlace = {}): string {
  const backslash = usesBackslash(path, place);
  const whole = withoutTrailing(path, backslash);
  return whole.slice(lastSeparator(whole, backslash) + 1) || whole;
}

/** The folder a path is in, as written; empty for a bare name (`NSString.deletingLastPathComponent`). */
export function parentFolder(path: string, place: PathPlace = {}): string {
  const backslash = usesBackslash(path, place);
  const whole = withoutTrailing(path, backslash);
  const at = lastSeparator(whole, backslash);
  if (at < 0) return "";
  if (at === 0) return whole.slice(0, 1);
  const parent = whole.slice(0, at);
  return /^[A-Za-z]:$/.test(parent) ? whole.slice(0, at + 1) : parent;
}

/** An absolute path in the system's own form, `.` and `..` resolved. */
export function normalizedPath(path: string, place: PathPlace = {}): string {
  if (!usesBackslash(path, place)) return `/${folded(path.split("/")).join("/")}`;
  const native = path.replace(GIT_BASH_DRIVE, (_, drive: string) => `${drive.toUpperCase()}:`).replaceAll("/", "\\");
  const root = /^(?:[A-Za-z]:|\\\\[^\\]+\\[^\\]+)/.exec(native)?.[0] ?? "";
  const rest = folded(native.slice(root.length).split("\\")).join("\\");
  return root.startsWith("\\\\") && rest === "" ? root : `${root}\\${rest}`;
}

function folded(parts: readonly string[]): string[] {
  const kept: string[] = [];
  for (const part of parts) {
    if (part === "..") kept.pop();
    else if (part !== "" && part !== ".") kept.push(part);
  }
  return kept;
}

/** What follows `folder` in `path`, as written, or undefined when the path is not inside it. An empty string is the folder itself. */
function inside(path: string, folder: string | undefined, place: PathPlace): string | undefined {
  if (!folder || !isAbsolutePath(path, place)) return undefined;
  const parts = (text: string): string[] => {
    const own = normalizedPath(text, place);
    return (usesBackslash(text, place) ? own.toLowerCase().split("\\") : own.split("/")).filter(Boolean);
  };
  const [outer, inner] = [parts(folder), parts(path)];
  if (inner.length < outer.length || outer.some((part, index) => part !== inner[index])) return undefined;
  const depth = inner.length - outer.length;
  if (depth === 0) return "";
  const written = withoutTrailing(path, usesBackslash(path, place)).split(usesBackslash(path, place) ? /[\\/]+/ : /\/+/);
  if (written.includes("..") || written.includes(".")) return normalizedPath(path, place).split(usesBackslash(path, place) ? "\\" : "/").slice(-depth).join(usesBackslash(path, place) ? "\\" : "/");
  const separator = usesBackslash(path, place) && !path.includes("/") ? "\\" : "/";
  return written.slice(-depth).join(separator);
}

/** The home folder as `~` (`PickyHomeRelativePath.abbreviate`). */
export function homeRelative(path: string, place: PathPlace): string {
  const rest = inside(path, place.home, place);
  if (rest === undefined) return path;
  return rest === "" ? "~" : `~${rest.includes("/") || !usesBackslash(path, place) || path.includes("/") ? "/" : "\\"}${rest}`;
}

/** Relative to the session's folder when inside it, else with `~` (`PickyToolCallCard.displayPath`). */
export function displayPath(path: string, place: PathPlace): string {
  const rest = inside(path, place.cwd, place);
  return rest ? rest : homeRelative(path, place);
}

/** A `cd` target as the folder it named: relative ones are taken from the session's folder (`PickyToolCallCard.resolve`). */
export function resolveFolder(folder: string, place: PathPlace): string {
  if (isAbsolutePath(folder, place) || /^[~$%]/.test(folder) || !place.cwd) return folder;
  return normalizedPath(`${place.cwd}/${folder}`, place);
}

/**
 * The file a recorded path opens, or undefined when it cannot be known (`PickyToolHistoryFilePathPolicy.urlToOpen`): a relative
 * path needs the session's folder, `~` the home folder. Nothing here looks at the disk.
 */
export function openablePath(path: string, place: PathPlace): string | undefined {
  const expand = (value: string): string | undefined => {
    if (!value.startsWith("~")) return value;
    return place.home && /^~(?:$|[\\/])/.test(value) ? `${place.home}${value.slice(1)}` : undefined;
  };
  if (path === "") return undefined;
  const expanded = expand(path);
  if (expanded === undefined) return undefined;
  if (isAbsolutePath(expanded, place)) return normalizedPath(expanded, place);
  const base = place.cwd === undefined ? undefined : expand(place.cwd);
  return base !== undefined && isAbsolutePath(base, place) ? normalizedPath(`${base}/${expanded}`, place) : undefined;
}
