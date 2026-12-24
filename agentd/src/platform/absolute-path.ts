/**
 * Whether text from another program names a file by its full path. For schemas: the web pages load those too, so this uses nothing of Node.
 *
 * On POSIX that is a leading `/`, as always. Windows also has a drive (`C:\x`, `C:/x`) and a network folder (`\\server\share\x`); `C:x`,
 * which depends on the drive's current folder, is not one. A leading `/` stays valid there, so nothing that was accepted before is refused.
 */
export function isAbsoluteFilePath(value: string, platform: string | undefined = processPlatform()): boolean {
  if (value.startsWith("/")) return true;
  return platform === "win32" && (/^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/]+[\\/][^\\/]/.test(value));
}

/** Undefined in a web page, which then keeps the POSIX rule. */
function processPlatform(): string | undefined {
  return (globalThis as { process?: { platform?: string } }).process?.platform;
}
