/**
 * Where Google Chrome keeps its browser-wide Local State, and how to open a URL in Chrome, per operating system
 * (docs/multi-platform-plan.md section 4.1). `picky chrome` reads the remote debugging toggle from Local State and
 * opens Chrome's setting page when it is off (agentd/src/features/chrome/remote-debugging-setup.ts).
 */
import { homedir } from "node:os";
import path from "node:path";
import type { PlatformDirectoryInput } from "./app-support-dir.js";

export function defaultChromeLocalStatePath(input: PlatformDirectoryInput = {}): string {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const home = input.homeDir ?? homedir();
  if (platform === "darwin") return path.posix.join(home, "Library", "Application Support", "Google", "Chrome", "Local State");
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    return path.win32.join(localAppData, "Google", "Chrome", "User Data", "Local State");
  }
  const configHome = env.XDG_CONFIG_HOME?.trim();
  const base = configHome && path.posix.isAbsolute(configHome) ? configHome : path.posix.join(home, ".config");
  return path.posix.join(base, "google-chrome", "Local State");
}

/**
 * The command that opens `url` in Google Chrome, starting it when it is not running, or undefined where Picky has
 * no verified way yet. On macOS, `open -b` hands chrome:// URLs to Chrome (checked with Chrome 151, 2026-11).
 */
export function openInChromeCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } | undefined {
  if (platform === "darwin") return { command: "/usr/bin/open", args: ["-b", "com.google.Chrome", url] };
  return undefined;
}
