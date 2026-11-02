import path from "node:path";

/**
 * Where Picky keeps the `gh` it downloaded, under the app support folder:
 *
 * - `Tools/gh/<version>/bin/gh`: the release as unpacked.
 * - `Tools/gh-bin/gh`: a link to the newest of those. This folder, not the versioned one, is what Picky's runtimes put at the end of
 *   their `PATH` (docs/github-connector-plan.md 4.2), so a copy installed while they run is found without restarting them, and
 *   a `gh` the user installed always wins.
 */
export function ghToolsRoot(appSupportDir: string): string {
  return path.join(appSupportDir, "Tools", "gh");
}

export function ghVersionDirectory(appSupportDir: string, version: string): string {
  return path.join(ghToolsRoot(appSupportDir), version);
}

export function ghBinaryPath(appSupportDir: string, version: string): string {
  return path.join(ghVersionDirectory(appSupportDir, version), "bin", "gh");
}

export function ghLinkDirectory(appSupportDir: string): string {
  return path.join(appSupportDir, "Tools", "gh-bin");
}

export function ghLinkPath(appSupportDir: string): string {
  return path.join(ghLinkDirectory(appSupportDir), "gh");
}
