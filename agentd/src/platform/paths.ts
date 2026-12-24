/**
 * Path rules that differ on Windows: two separators, a drive letter, names that ignore case, and the POSIX spellings Git Bash prints.
 *
 * Every function takes the platform, so one platform's rules can be tested on another, and decides from the text alone: nothing here
 * looks at the disk. Resolve links with `realpath` first where they matter (`isInside`). On POSIX a backslash is an ordinary character
 * of a name and is never treated as a separator.
 */
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** `node:path` for a platform. */
export function pathFor(platform: NodeJS.Platform = process.platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Expands a leading `~` or `~/`, and on Windows `~\`. Anything else, `~name` included, is returned unchanged. */
export function expandHome(value: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || (platform === "win32" && value.startsWith("~\\"))) return pathFor(platform).join(home, value.slice(2));
  return value;
}

/**
 * On Windows, turns the way Git Bash, MSYS, Cygwin, and WSL write a drive (`/c/Users/x`, `/cygdrive/c/x`, `/mnt/c/x`) into
 * `C:\Users\x`. The rule is the Pi SDK's `normalizeWindowsShellPath`, so Picky and the tool that wrote a file name the same one.
 * Any other path, and every path on POSIX, is returned unchanged.
 */
export function toNativePath(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return value;
  const match = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(value);
  if (!match) return value;
  return `${match[1]!.toUpperCase()}:\\${match[2]?.replaceAll("/", "\\") ?? ""}`;
}

/** Whether the value starts with a Windows drive (`C:\x`, `C:/x`), which otherwise reads like a URL scheme. Always false on POSIX. */
export function hasDrivePrefix(value: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && /^[a-z]:[\\/]/i.test(value);
}

/** The path a `file:` URL names: without the slash before a drive letter on Windows, the decoded URL path on POSIX. Throws on a bad URL. */
export function pathOfFileUrl(url: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? fileURLToPath(url, { windows: true }) : decodeURIComponent(new URL(url).pathname);
}

/**
 * Whether `child` is `parent` or lies below it, with `.` and `..` resolved. Both must be absolute; a relative path is never inside.
 * Windows compares without case and with either separator, reads a Git Bash path as `folderKey` does, and calls a path without a drive
 * (`\x`) outside, because its drive is the one this process happens to be on. For an access check pass real paths: a link is not
 * followed here.
 */
export function isInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const flavor = pathFor(platform);
  const [from, to] = [toNativePath(parent, platform), toNativePath(child, platform)];
  if (!namesOnePlace(from, platform) || !namesOnePlace(to, platform)) return false;
  const relative = flavor.relative(from, to);
  return relative !== ".." && !relative.startsWith(`..${flavor.sep}`) && !flavor.isAbsolute(relative);
}

/** Absolute, and on Windows with a drive or a network share. */
function namesOnePlace(value: string, platform: NodeJS.Platform): boolean {
  const flavor = pathFor(platform);
  return flavor.isAbsolute(value) && (platform !== "win32" || flavor.parse(value).root.length > 1);
}

/**
 * `relativePath` below `root` with `.` and `..` resolved, or undefined when the result is not strictly below it. Only the text is looked at.
 * Windows also resolves `..\`, and refuses a `:`, which names a drive or a file's hidden stream.
 */
export function resolveBelow(root: string, relativePath: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === "win32") {
    if (relativePath.includes(":")) return undefined;
    const folder = normalizeFolder(root, platform);
    const resolved = normalizeFolder(`${folder}\\${relativePath}`, platform);
    return resolved !== folder && isInside(folder, resolved, platform) ? resolved : undefined;
  }
  const folder = trimTrailingSlashes(path.posix.normalize(root));
  const resolved = trimTrailingSlashes(path.posix.normalize(`${folder}/${relativePath}`));
  const prefix = folder.endsWith("/") ? folder : `${folder}/`;
  return resolved.startsWith(prefix) && resolved.length > prefix.length ? resolved : undefined;
}

function trimTrailingSlashes(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

/**
 * One spelling of a folder, to store and to show: `.`, `..`, and repeated separators resolved and no trailing separator. On Windows
 * also `\` only, an upper-case drive letter, and a Git Bash path made native; the case of the names stays. Compare with `folderKey`.
 */
export function normalizeFolder(folder: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") {
    const normalized = path.posix.normalize(folder);
    return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
  }
  const native = toNativePath(folder, platform);
  // A bare `C:` means "the current folder of drive C" to Windows; as the name of a folder it is the drive.
  const normalized = path.win32.normalize(/^[a-z]:$/i.test(native) ? `${native}\\` : native).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  const root = path.win32.parse(normalized).root;
  return normalized.length > root.length && normalized.endsWith("\\") ? normalized.slice(0, -1) : normalized;
}

/** `normalizeFolder` on Windows, the folder as given on POSIX: for an id made of a path that already exists for the POSIX spelling. */
export function nativeSpelling(folder: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? normalizeFolder(folder, platform) : folder;
}

/** The identity of a folder, for comparing and for map keys only: `normalizeFolder`, without case on Windows. Never show it or open it. */
export function folderKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = normalizeFolder(folder, platform);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** The path with `/` between its parts, as git and the phone write it. Unchanged on POSIX. */
export function toForwardSlashes(value: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? value.replaceAll("\\", "/") : value;
}

const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;

/**
 * One file or folder name (not a path) that Windows can store. There, control characters and those NTFS refuses become `_`, trailing dots and spaces go,
 * and a device name gets a `_` in front, with or without an extension: writing to `nul.txt` would lose the data. On POSIX the name is
 * returned unchanged, so this does not replace a caller's own check for `/` and `..`. Two names can become the same one.
 */
export function safeFileName(name: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return name;
  const cleaned = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").replace(/[. ]+$/, "");
  if (cleaned === "") return "_";
  const stem = cleaned.split(".", 1)[0]!.trimEnd();
  return WINDOWS_DEVICE_NAME.test(stem) ? `_${cleaned}` : cleaned;
}
