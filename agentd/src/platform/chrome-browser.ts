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
 * no verified way yet. On macOS, `open -b` hands chrome:// URLs to Chrome (checked with Chrome 156, 2026-11).
 * Windows has no such way: Chrome takes a URL there from its command line only, and drops a `chrome://` one without a word
 * (`ValidateLaunchUrlWebUnsafe` in Chromium's `startup/url_util.cc`, read 2026-12), so a page would be reported as opened that is not.
 * There Picky names the page and the user opens it (audit item CH-01).
 */
export function openInChromeCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } | undefined {
  if (platform === "darwin") return { command: "/usr/bin/open", args: ["-b", "com.google.Chrome", url] };
  return undefined;
}

/** How an agent starts Chrome when it does not run, as a clause of a sentence. */
export function openChromeHint(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return "ask the user to open it";
  return "open it with picky device run --stdin and {\"steps\":[{\"op\":\"open\",\"app\":\"com.google.Chrome\"}]}";
}

/** Why Chrome's profile folder may not be readable although Chrome runs with remote debugging on, and what the user can do. */
export function chromeProfileAccessHint(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    return "Picky could not use the DevToolsActivePort file in Chrome's profile folder (%LOCALAPPDATA%\\Google\\Chrome\\User Data): "
      + "ask the user to close every Chrome window, open Chrome again under the same Windows account as Picky, and check that remote debugging is still on.";
  }
  return "macOS is likely keeping Picky from reading Chrome's profile folder (DevToolsActivePort): "
    + "ask the user to turn Picky on in System Settings > Privacy & Security > Full Disk Access (off and on again if it already is), then quit and reopen Picky.";
}

const WINDOWS_PROFILE_ADVICE = "ask the user to close every Chrome window, open Chrome again under the same Windows account as Picky, and check that remote debugging is still on";

/** What `picky chrome --help` says about the first connection, after "turned on, and the user presses Allow once." */
export function chromeSetupHelp(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `When it is off, ask the user to open that page in Chrome and turn it on. If it is on and Chrome is running but connecting still fails, ${WINDOWS_PROFILE_ADVICE}.`;
  return "When it is off, Picky opens that page in Chrome; ask the user to turn it on there. If it is on and Chrome is running but connecting still fails, ask the user to turn Picky on in System Settings > Privacy & Security > Full Disk Access (off and on again if it already is) and reopen Picky.";
}

/** The main agent's rule for a connection that failed, after "tell the user exactly that and what to turn on". */
export function chromeSetupRule(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `; Picky cannot open chrome://inspect/#remote-debugging on Windows, so ask the user to open that page in Chrome and turn it on. If Chrome is not running, ask the user to open it, then run the command again. If Chrome is running with remote debugging on and it still cannot connect, ${WINDOWS_PROFILE_ADVICE}.`;
  return "; when it says Picky opened chrome://inspect/#remote-debugging, ask the user to turn it on in that tab. If Chrome is not running, open it with `picky device run --stdin` and `{\"steps\":[{\"op\":\"open\",\"app\":\"com.google.Chrome\"}]}`, then run the command again. If Chrome is running with remote debugging on and it still cannot connect, macOS is likely keeping Picky from reading Chrome's profile folder: ask the user to turn Picky on in System Settings > Privacy & Security > Full Disk Access (off and on again if it already is), then quit and reopen Picky.";
}
