/**
 * How often to look at a watched file in addition to `fs.watch`, or undefined where its events are enough. NTFS may report a file's new
 * size only when the writer closes its handle, so on Windows a file that a program keeps open and appends to can grow without an event.
 */
export function watchBackupPollMs(platform: NodeJS.Platform = process.platform): number | undefined {
  return platform === "win32" ? 1_000 : undefined;
}
