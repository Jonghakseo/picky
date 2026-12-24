/**
 * Whether a write failed because nobody reads the other end any more. POSIX says `EPIPE`. On Windows a pipe whose reader is gone can
 * also end in `EOF`, `ECONNRESET`, or a stream Node already destroyed, depending on when the write was under way (audit item DL-10).
 */
const WINDOWS_CODES: ReadonlySet<string> = new Set(["EPIPE", "EOF", "ECONNRESET", "ERR_STREAM_DESTROYED"]);

export function isBrokenPipeError(error: NodeJS.ErrnoException, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return error.code === "EPIPE";
  return error.code !== undefined && WINDOWS_CODES.has(error.code);
}
