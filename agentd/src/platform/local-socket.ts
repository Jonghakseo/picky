/**
 * Whether a local server listens on a named pipe (`\\.\pipe\name`) instead of a socket file. `net` takes either as its `path`, but a pipe
 * is no file: it has no folder, no mode, and is gone with the process that made it.
 */
export function usesNamedPipes(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}
