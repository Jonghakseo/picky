import { rm } from "node:fs/promises";

/**
 * Removes a folder that another process was using. Windows refuses that while a process works in the folder or has a file in it open, which
 * passes soon when the process has just been ended, so it is tried for about ten seconds there. Resolves to whether the folder is gone;
 * on POSIX, where nobody can hold one, nothing is done and the answer is false.
 */
export async function removeHeldFolder(folder: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== "win32") return false;
  // Node waits one `retryDelay` longer after each attempt.
  return await rm(folder, { recursive: true, force: true, maxRetries: 12, retryDelay: 125 }).then(() => true, () => false);
}
