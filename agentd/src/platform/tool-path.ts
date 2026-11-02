/**
 * Directories appended to `PATH` when the Host starts `git` and `gh`, so a process launched from a
 * desktop shell with a minimal environment (Finder on macOS) still finds the user's tools.
 *
 * This is the one place agentd decides those directories per operating system
 * (docs/multi-platform-plan.md, section 4.1). The macOS list is what `runGHProcess` in
 * `Picky/Sessions/PickyGitHubPullRequestStatus.swift` appended until step 3a-3c deleted it.
 */
export function extraToolDirectories(platform: NodeJS.Platform = process.platform): readonly string[] {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  if (platform === "win32") return [];
  return ["/usr/local/bin", "/usr/bin", "/bin"];
}

/** The folders a Homebrew `gh` lives in, to label where a found tool came from. */
export function homebrewToolDirectories(platform: NodeJS.Platform = process.platform): readonly string[] {
  return platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [];
}
