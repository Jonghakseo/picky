/**
 * The user's own Tailscale: where its command line and its app are, how each is started, and where it is downloaded. Mirrors
 * `PickyTailscaleCLI` in `Picky/Remote/PickyRemoteTailscale.swift`; the Mac app also asks LaunchServices for the app's folder, which a
 * Node process cannot, so an app outside both Applications folders is found only through the command it installs. Picky never installs
 * Tailscale.
 */
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { copyEnvironment, environmentValue } from "./env.js";
import { findExecutable, isExecutableFile } from "./find-executable.js";

export interface TailscaleRules {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  isExecutable?: (file: string) => boolean;
}

/** Both macOS apps (App Store and the standalone download) ship the command line as the app's own executable. */
const MAC_APP_EXECUTABLE = "Contents/MacOS/Tailscale";

export function tailscaleCandidatePaths(rules: TailscaleRules = {}): string[] {
  const { platform = process.platform, env = process.env, home = homedir() } = rules;
  if (platform === "win32") return windowsFolders(env).map((folder) => win32.join(folder, "tailscale.exe"));
  const nix = [posix.join(home, ".nix-profile/bin/tailscale"), "/run/current-system/sw/bin/tailscale"];
  if (platform !== "darwin") return ["/usr/bin/tailscale", "/usr/local/bin/tailscale", ...nix];
  return [
    ...macApps(home).map((app) => posix.join(app, MAC_APP_EXECUTABLE)),
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
    "/opt/local/bin/tailscale",
    ...nix,
  ];
}

/**
 * The command line, looked up again on every call so that an install shows without a restart. On Windows `PATH` comes first, then the
 * installer's folder: a Host that was already running keeps the `PATH` from before the install.
 */
export function locateTailscale(rules: TailscaleRules = {}): string | undefined {
  const { platform = process.platform, env = process.env } = rules;
  const isExecutable = rules.isExecutable ?? ((file: string) => isExecutableFile(file, { platform, env }));
  const onPath = platform === "win32" ? findExecutable("tailscale", { platform, env, isExecutable }) : undefined;
  return onPath ?? tailscaleCandidatePaths(rules).find(isExecutable);
}

/** How to bring the Tailscale app forward to sign in; undefined for an install that is only a command line. */
export function tailscaleAppCommand(rules: TailscaleRules = {}): { command: string; args: string[] } | undefined {
  const { platform = process.platform, env = process.env, home = homedir() } = rules;
  const isExecutable = rules.isExecutable ?? ((file: string) => isExecutableFile(file, { platform, env }));
  if (platform === "win32") {
    const app = windowsFolders(env).map((folder) => win32.join(folder, "tailscale-ipn.exe")).find(isExecutable);
    return app === undefined ? undefined : { command: app, args: [] };
  }
  if (platform !== "darwin") return undefined;
  const app = macApps(home).find((folder) => isExecutable(posix.join(folder, MAC_APP_EXECUTABLE)));
  return app === undefined ? undefined : { command: "/usr/bin/open", args: [app] };
}

export function tailscaleDownloadUrl(platform: NodeJS.Platform = process.platform): string {
  const page = platform === "win32" ? "windows" : platform === "darwin" ? "mac" : "linux";
  return `https://tailscale.com/download/${page}`;
}

/**
 * The environment the command line gets: the Host's own without anything of Picky's, whose tokens are in it. `TAILSCALE_BE_CLI` makes
 * the macOS app's executable act as the command line; without a shell-like environment it tries to open its window and exits 0.
 */
export function tailscaleEnvironment(base: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env = copyEnvironment(base, platform);
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("PICKY_")) delete env[key];
  env.TAILSCALE_BE_CLI = "1";
  return env;
}

function macApps(home: string): string[] {
  return ["/Applications/Tailscale.app", posix.join(home, "Applications/Tailscale.app")];
}

function windowsFolders(env: NodeJS.ProcessEnv): string[] {
  const roots = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"].flatMap((name) => environmentValue(env, name, "win32")?.trim() || []);
  return [...new Set(roots)].map((root) => win32.join(root, "Tailscale"));
}
