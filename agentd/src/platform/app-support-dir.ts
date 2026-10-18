/**
 * The folder Picky keeps daemon state in when `PICKY_APP_SUPPORT_DIR` is not
 * set: sessions, artifacts, logs, and the `agentd-connection.json` file the CLI
 * reads to find the running daemon.
 *
 * This is the one place agentd decides that location per operating system
 * (docs/multi-platform-plan.md, step 0). Callers keep their own rules for the
 * `PICKY_APP_SUPPORT_DIR` override and ask this module only for the fallback.
 *
 * The macOS path is a compatibility contract: installed builds already keep
 * their data there. The Windows and Linux folders follow platform conventions
 * and stay provisional until a desktop client for those systems exists; that
 * client will pass `PICKY_APP_SUPPORT_DIR` explicitly, as Picky.app does.
 */
import { homedir } from "node:os";
import path from "node:path";

export const PICKY_APP_DIRECTORY_NAME = "Picky";

export interface PlatformDirectoryInput {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function defaultPickyAppSupportDir(input: PlatformDirectoryInput = {}): string {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const home = input.homeDir ?? homedir();
  if (platform === "darwin") {
    return path.posix.join(home, "Library", "Application Support", PICKY_APP_DIRECTORY_NAME);
  }
  if (platform === "win32") {
    // Machine-local, not Roaming: the folder holds a live daemon port and token,
    // absolute paths into this machine, and logs that should not follow a profile.
    const localAppData = env.LOCALAPPDATA?.trim();
    const base = localAppData && path.win32.isAbsolute(localAppData)
      ? localAppData
      : path.win32.join(home, "AppData", "Local");
    return path.win32.join(base, PICKY_APP_DIRECTORY_NAME);
  }
  // XDG Base Directory: a relative XDG_DATA_HOME is invalid and must be ignored.
  const dataHome = env.XDG_DATA_HOME?.trim();
  const base = dataHome && path.posix.isAbsolute(dataHome)
    ? dataHome
    : path.posix.join(home, ".local", "share");
  return path.posix.join(base, PICKY_APP_DIRECTORY_NAME);
}
