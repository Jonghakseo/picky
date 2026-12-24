/** An absolute path for a fixture, written `/work/app`: that on POSIX, `C:\work\app` on Windows. For paths nothing opens. */
export function testPath(posixPath: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `C:${posixPath.replaceAll("/", "\\")}` : posixPath;
}
