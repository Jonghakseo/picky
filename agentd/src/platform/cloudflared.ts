/**
 * Where the user's own `cloudflared` lives, for the Cloudflare entrance's temporary address that the Host runs
 * (docs/remote-pwa-implementation.md 3.1). Mirrors `PickyCloudflaredCLI` in `Picky/Remote/PickyCloudflareQuickTunnel.swift`:
 * Homebrew (Apple silicon, Intel), MacPorts, and Nix. On Windows the folders of its installer and of WinGet, after `PATH`: a background
 * Host keeps the `PATH` from its start, so a `cloudflared` installed later is only found by its folder. Picky never installs it.
 */
import { accessSync, constants, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { environmentValue } from "./env.js";
import { findExecutable } from "./find-executable.js";
import { inspectProcess, type ProcessInfo } from "./process-inspector.js";
import { killProcessTree } from "./process-tree.js";
import { execFileSync } from "./spawn.js";

export function cloudflaredCandidatePaths(home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === "win32") return windowsCandidatePaths(env);
  const nix = [join(home, ".nix-profile", "bin", "cloudflared"), "/run/current-system/sw/bin/cloudflared"];
  if (platform === "darwin") return ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared", "/opt/local/bin/cloudflared", ...nix];
  return ["/usr/local/bin/cloudflared", "/usr/bin/cloudflared", ...nix];
}

function windowsCandidatePaths(env: NodeJS.ProcessEnv): string[] {
  const below = (variable: string, ...segments: string[]): string[] => {
    const folder = environmentValue(env, variable, "win32");
    return folder ? [win32.join(folder, ...segments, "cloudflared.exe")] : [];
  };
  return [
    ...below("ProgramFiles", "cloudflared"),
    ...below("ProgramFiles(x86)", "cloudflared"),
    ...below("LOCALAPPDATA", "Microsoft", "WinGet", "Links"),
    ...below("ProgramFiles", "WinGet", "Links"),
  ];
}

export function locateCloudflared(candidates: readonly string[] = cloudflaredCandidatePaths(), platform: NodeJS.Platform = process.platform): string | undefined {
  const onPath = platform === "win32" ? findExecutable("cloudflared", { platform }) : undefined;
  if (onPath !== undefined) return onPath;
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here; try the next one.
    }
  }
  return undefined;
}

/** Picky's own empty `cloudflared` configuration, kept next to the tunnel's pid file. */
export const QUICK_TUNNEL_CONFIG_FILE_NAME = "cloudflared-quick-tunnel.yml";

/**
 * Writes Picky's empty `cloudflared` configuration (again, so nothing left in it survives) and returns its path.
 * Only the file Picky owns; the user's `~/.cloudflared` is never touched.
 */
export function writeQuickTunnelConfig(dir: string): string {
  const path = join(dir, QUICK_TUNNEL_CONFIG_FILE_NAME);
  writeFileSync(path, "", { mode: 0o600 });
  return path;
}

/**
 * `--config`: without it `cloudflared` reads the user's own `~/.cloudflared/config.yml` (or `/etc/cloudflared`,
 * `/usr/local/etc/cloudflared`). Ingress rules there win over `--url`, so a Mac set up for a named tunnel gets a
 * working address whose every request hits that file's final `http_status:404`. An empty file of Picky's own keeps
 * the temporary address independent of it. It is a flag of the `tunnel` command, so it follows `tunnel`.
 * `--no-autoupdate`: an update would restart the process and change the address under a paired phone.
 * `--protocol http2`: a Quick Tunnel otherwise pins QUIC and never connects on networks that drop UDP 7844.
 */
export function cloudflaredQuickTunnelArguments(port: number, configPath: string): string[] {
  return ["tunnel", "--config", configPath, "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${port}`];
}

/** Stops the pid only when it still runs `cloudflared`, so a recycled pid never kills something else. */
export async function stopLeftoverCloudflared(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  inspect: (pid: number) => Promise<ProcessInfo | undefined> = (target) => inspectProcess(target, { maxAgeMs: 0 }),
  kill: (pid: number, startedAt: number | undefined) => Promise<unknown> =
    (target, startedAt) => killProcessTree(target, { signal: "SIGKILL", ...(startedAt === undefined ? {} : { startedAt }) }),
): Promise<void> {
  try {
    if (platform === "win32") {
      const info = await inspect(pid);
      if (runsCloudflared(info?.commandLine)) await kill(pid, info?.startedAt);
      return;
    }
    const command = execFileSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8", timeout: 2_000 }).trim();
    if (!command.endsWith("cloudflared")) return;
    process.kill(pid, "SIGTERM");
  } catch {
    // Gone already, or not ours to signal.
  }
}

/** Whether the program of a Windows command line, not one of its arguments, is `cloudflared`. */
function runsCloudflared(commandLine: string | undefined): boolean {
  const program = /^\s*(?:"([^"]+)"|(\S+))/.exec(commandLine ?? "");
  return /^cloudflared(?:\.exe)?$/i.test(win32.basename(program?.[1] ?? program?.[2] ?? ""));
}
