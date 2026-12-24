import path from "node:path";
import { nativeProgramName } from "../../platform/native-program.js";

/**
 * Where Picky keeps the `gh` it downloaded, under the app support folder:
 *
 * - `Tools/gh/<version>/bin/gh`: the release as unpacked.
 * - `Tools/gh-bin/gh`: a link to the newest of those. This folder, not the versioned one, is what Picky's runtimes put at the end of
 *   their `PATH` (docs/github-connector-plan.md 4.2), so a copy installed while they run is found without restarting them, and
 *   a `gh` the user installed always wins.
 *
 * On Windows the program is `gh.exe` in both places, and the second is a hard link or a copy (`platform/native-program.ts`).
 */
export function ghToolsRoot(appSupportDir: string): string {
  return path.join(appSupportDir, "Tools", "gh");
}

export function ghVersionDirectory(appSupportDir: string, version: string): string {
  return path.join(ghToolsRoot(appSupportDir), version);
}

export function ghBinaryPath(appSupportDir: string, version: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(ghVersionDirectory(appSupportDir, version), "bin", nativeProgramName("gh", platform));
}

export function ghLinkDirectory(appSupportDir: string): string {
  return path.join(appSupportDir, "Tools", "gh-bin");
}

export function ghLinkPath(appSupportDir: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(ghLinkDirectory(appSupportDir), nativeProgramName("gh", platform));
}
