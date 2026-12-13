/**
 * Where the user's own `cloudflared` lives, for the Cloudflare entrance's temporary address that the Host runs
 * (docs/remote-pwa-implementation.md 3.1). Mirrors `PickyCloudflaredCLI` in `Picky/Remote/PickyCloudflareQuickTunnel.swift`:
 * Homebrew (Apple silicon, Intel), MacPorts, and Nix. Picky never installs it.
 */
import { accessSync, constants, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function cloudflaredCandidatePaths(home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const nix = [join(home, ".nix-profile", "bin", "cloudflared"), "/run/current-system/sw/bin/cloudflared"];
  if (platform === "darwin") return ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared", "/opt/local/bin/cloudflared", ...nix];
  if (platform === "win32") return [];
  return ["/usr/local/bin/cloudflared", "/usr/bin/cloudflared", ...nix];
}

export function locateCloudflared(candidates: readonly string[] = cloudflaredCandidatePaths()): string | undefined {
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
