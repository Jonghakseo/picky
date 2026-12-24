/**
 * Whether the Mac app is the writer of an app support folder's `Settings/settings.json`. Picky.app always uses the default folder
 * (`PickyAppSupport.defaultRoot`), so on macOS that folder is the app's, running or not. Any other folder, and every folder on another
 * system, has no Mac app.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import { defaultPickyAppSupportDir } from "./app-support-dir.js";

export function macAppOwnsSettings(appSupportDir: string, options: { platform?: NodeJS.Platform; homeDir?: string } = {}): boolean {
  if ((options.platform ?? process.platform) !== "darwin") return false;
  const own = defaultPickyAppSupportDir({ platform: "darwin", ...(options.homeDir ? { homeDir: options.homeDir } : {}) });
  return folderIdentity(appSupportDir) === folderIdentity(own);
}

/** Whether the voice keys' Keychain items are the Mac app's: it stores them in its own encoding, and macOS asks the user when another program reads one. */
export function macAppOwnsSecrets(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin";
}

/** Links resolved as far as the folder exists, and without case, as the Mac's file system compares names. */
function folderIdentity(folder: string): string {
  const absolute = path.resolve(folder);
  try {
    return realpathSync.native(absolute).toLowerCase();
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute.toLowerCase() : path.join(folderIdentity(parent), path.basename(absolute)).toLowerCase();
  }
}
