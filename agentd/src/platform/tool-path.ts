import { existsSync } from "node:fs";
import path from "node:path";
import { environmentValue } from "./env.js";

/**
 * Directories appended to `PATH` when the Host starts `git` and `gh`, so a process launched from a
 * desktop shell with a minimal environment (Finder on macOS) still finds the user's tools.
 *
 * This is the one place agentd decides those directories per operating system
 * (docs/multi-platform-plan.md, section 4.1). The macOS list is what `runGHProcess` in
 * `Picky/Sessions/PickyGitHubPullRequestStatus.swift` appended until step 3a-3c deleted it.
 *
 * On Windows an installer changes the `PATH` of processes started later, not of a Host that runs. The folders there are where the
 * GitHub CLI, WinGet, Scoop, and Git for Windows put programs, each only while it exists: ask again for every lookup.
 */
export function extraToolDirectories(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (folder: string) => boolean = existsSync,
): readonly string[] {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  if (platform === "win32") return windowsToolDirectories(env).filter(exists);
  return ["/usr/local/bin", "/usr/bin", "/bin"];
}

function windowsToolDirectories(env: NodeJS.ProcessEnv): string[] {
  const below = (variable: string, ...parts: string[]): string[] => {
    const root = environmentValue(env, variable, "win32")?.trim();
    return root && path.win32.isAbsolute(root) ? [path.win32.join(root, ...parts)] : [];
  };
  return [
    ...below("ProgramFiles", "GitHub CLI"),
    ...below("LOCALAPPDATA", "Microsoft", "WinGet", "Links"),
    ...below("USERPROFILE", "scoop", "shims"),
    ...below("ProgramFiles", "Git", "cmd"),
  ];
}

/** The folders a Homebrew `gh` lives in, to label where a found tool came from. */
export function homebrewToolDirectories(platform: NodeJS.Platform = process.platform): readonly string[] {
  return platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : [];
}

/**
 * The folders a background Host appends to `PATH` before it starts its daemons, after the entries `PATH` already has. launchd gives a
 * LaunchAgent the same minimal `PATH` that Finder gives an app, so this is the list the app appended for the Host it started
 * (`augmentedExecutablePATH` in `Picky/PickyAgentDaemonLauncher.swift`), in the same order.
 */
export function launchPathFallbacks(home: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): readonly string[] {
  const pnpmHome = environmentValue(env, "PNPM_HOME", platform)?.trim() || undefined;
  if (platform === "darwin") {
    return [`${home}/Library/pnpm`, ...(pnpmHome ? [pnpmHome] : []), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  }
  if (platform === "win32") return pnpmHome ? [pnpmHome] : [];
  return [...(pnpmHome ? [pnpmHome] : []), "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
}

/**
 * The folders searched for the `pi` executable after `PATH`, when the user named none (`searchPathDirectories` in
 * `Picky/App/PickyPiInstallation.swift`, without its leading `~/.pi/agent/bin`, which the caller adds).
 */
export function piSearchFallbacks(platform: NodeJS.Platform = process.platform): readonly string[] {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  if (platform === "win32") return [];
  return ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
}
